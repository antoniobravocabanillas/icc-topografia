import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getStore } from "@netlify/blobs";
import { blobOperation, confirmCandidate, confirmSite } from "./capability-s24-blobs.mjs";
import policy from "./lib/capability-hosting.cjs";
import { stagingRunnerEnvironmentFromValues, stagingRunnerKeys } from "./lib/platform-staging-runner";
import { isolateStagingDotenv } from "./lib/staging-dotenv-isolation";

const root = process.cwd();
let phase = "arguments";
async function main() {
  assert.deepEqual(process.argv.slice(2), ["--confirm=s24-capability-isolated-only"]);
  assert.ok(!process.env.NETLIFY && !process.env.CI, "Independent local operator only");
  const git = (args: string[]) => execFileSync("git", args, { cwd: root, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const candidate = confirmCandidate(undefined, git);
  const config = JSON.parse(await readFile(path.join(process.env.APPDATA!, "netlify/Config/config.json"), "utf8"));
  const token = config.users[config.userId]?.auth?.token;
  assert.ok(token);
  const api = async (resource: string) => {
    const response = await fetch("https://api.netlify.com/api/v1/" + resource, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const env = async (site: { id: string; account_id: string }) => {
    const entries = await api(`accounts/${site.account_id}/env?site_id=${site.id}`) as { key: string; values: { context: string; value: string }[] }[];
    return Object.fromEntries(entries.map(row => [row.key, row.values.find(value => value.context === "production")?.value ?? row.values.find(value => value.context === "all")?.value]));
  };
  phase = "deployment-boundaries";
  const web = await api("sites/" + policy.WEB_SITE_ID);
  const service = await api("sites/" + policy.SERVICE_SITE_ID);
  assert.equal(web.account_id, "644eb8d7215501088f6b8153");
  assert.equal(service.account_id, web.account_id);
  confirmSite(service);
  assert.equal(web.name, "terraqo-s24-isolated-20261201");
  const webEnv = await env(web), serviceEnv = await env(service);
  policy.assertWebEnvironment(webEnv, { remote: true });
  policy.assertServiceEnvironment({ ...serviceEnv, SITE_ID: service.id });
  assert.equal(webEnv.TERRAQO_CAPABILITY_TRANSPORT_KEY, serviceEnv.TERRAQO_CAPABILITY_TRANSPORT_KEY);
  const assertDeployment = async (site: typeof web, mode: "web" | "service") => {
    const current = await api("sites/" + site.id);
    assert.equal(current.published_deploy.id, site.published_deploy.id, "Published deployment changed during acceptance");
    assert.equal(current.published_deploy.state, "ready");
    assert.equal(current.published_deploy.commit_ref, candidate);
    const marker = await api(`sites/${site.id}/files/__terraqo_capability_candidate.json`);
    assert.equal(marker.sha, createHash("sha1").update(JSON.stringify({ mode, siteId: site.id, commit: candidate })).digest("hex"));
  };
  await assertDeployment(web, "web");
  await assertDeployment(service, "service");
  phase = "isolated-runner-environment";
  const snapshotPath = path.join(root, ".netlify/capability-operator/web-before.dpapi").replaceAll("'", "''");
  const snapshotJson = execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `$ErrorActionPreference='Stop'; $s=(Get-Content -LiteralPath '${snapshotPath}' -Raw).Trim() | ConvertTo-SecureString; [Console]::Write(([Net.NetworkCredential]::new('',$s)).Password)`],
  { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 15000 });
  const snapshot = JSON.parse(snapshotJson) as { key: string; values: { context: string; value: string }[] }[];
  const allowed = new Set<string>(stagingRunnerKeys);
  const values = Object.fromEntries(snapshot.filter(row => allowed.has(row.key)).map(row => [row.key,
    row.values.find(value => value.context === "production")?.value ?? row.values.find(value => value.context === "all")?.value]));
  // A synthetic-invalid trial credential can never enter the fixture runner.
  assert.equal(serviceEnv.DATABASE_URL, values.B5_GATE_DATABASE_URL);
  values.AUTH_SECRET = serviceEnv.AUTH_SECRET;
  values.TERRAQO_STAGING_MUTATING_TESTS = "xbgyiwsojcnxyybpupmp:s24-http-fixtures";
  values.TERRAQO_WORKSPACE_PUBLICATION_V1 = "true";
  const environment = stagingRunnerEnvironmentFromValues(values, process.env);
  const restore = isolateStagingDotenv(root);
  const dir = path.join(root, "output/capability-s24-blobs");
  const store = getStore({ siteID: policy.SERVICE_SITE_ID, name: "terraqo-worklog-evidence", token, consistency: "strong" });
  let manifest: Awaited<ReturnType<typeof blobOperation>> | undefined;
  let exitCode: number | null = null;
  let acceptance: Record<string, unknown> | undefined;
  try {
    phase = "service-owned-blobs";
    manifest = await blobOperation("prepare", { dir, store, candidate, expectedRun: undefined });
    environment.PLATFORM_STAGING_S24_BLOB_RUN = manifest.runId;
    phase = "s24-http";
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ["--conditions=react-server", "--import", "tsx", path.join(root, "scripts/test-platform-staging-s24-http.ts")],
        { cwd: root, env: environment, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill(), 35 * 60 * 1000);
      child.stdout.on("data", chunk => { stdout = (stdout + String(chunk)).slice(-2_000_000); });
      // Driver exceptions may contain credentials. No raw diagnostic escapes.
      child.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-500_000); });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
    exitCode = result.code;
    for (const line of result.stdout.split(/\r?\n/)) {
      if (!line.startsWith("{")) continue;
      try { const parsed = JSON.parse(line); if (parsed.passed === true && parsed.runId === manifest.runId && parsed.databaseCleanup === "matched") acceptance = parsed; } catch { /* Non-receipt diagnostics are never accepted. */ }
    }
    // Preserve only the verifier's synthetic fixture identities if it fails.
    // Raw driver exceptions and request URLs never enter the receipt.
    if (exitCode !== 0) {
      let caseFailure: Record<string, unknown> | undefined;
      let cleanup: Record<string, unknown> | undefined;
      for (const line of result.stderr.split(/\r?\n/)) {
        try {
          if (line.startsWith("S24_WORK_CASE_FAILURE ")) {
            const item = JSON.parse(line.slice("S24_WORK_CASE_FAILURE ".length));
            if (/^[a-z0-9-]{1,60}$/.test(item.checkpoint) && Number.isInteger(item.status) && Number.isInteger(item.expected)) {
              caseFailure = { checkpoint: item.checkpoint, status: item.status, expected: item.expected };
              if (/^(pre-authorization|media-lookup|blob-read|post-authorization|response)$/.test(item.mediaStage)) caseFailure.mediaStage = item.mediaStage;
              if (/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(item.trace)) caseFailure.trace = item.trace;
              if (/^[A-Z0-9]{26}$/.test(item.netlifyRequest)) caseFailure.netlifyRequest = item.netlifyRequest;
            }
            continue;
          }
          const value = JSON.parse(line);
          if (value.runId !== manifest.runId || !/^[a-f0-9]{12}$/.test(value.databaseFixtureId) || !["matched", "failed"].includes(value.databaseCleanup)) continue;
          const suffix = value.databaseFixtureId as string;
          cleanup = { runId: manifest.runId, databaseFixtureId: suffix, databaseCleanup: value.databaseCleanup,
            userIds: ["owner", "reviewer", "stranger"].map(role => `s24-${role}-${suffix}`), workspaceIds: [`s24-a-${suffix}`, `s24-b-${suffix}`] };
        } catch { /* Ignore all non-receipt stderr. */ }
      }
      await mkdir("output/capability-hosting", { recursive: true });
      await writeFile("output/capability-hosting/s24-failed.json", JSON.stringify({ passed: false, candidate, runId: manifest.runId,
        exitCode, caseFailure, cleanup: cleanup ?? "unknown; inspect exact owned run before retrying", blobManifest: "output/capability-s24-blobs/active.json" }, null, 2));
    }
    assert.equal(exitCode, 0, "Existing S24 verifier failed");
    assert.ok(acceptance, "S24 verifier did not emit its successful cleanup receipt");
    await assertDeployment(web, "web");
    await assertDeployment(service, "service");
  } finally {
    try { if (manifest) await blobOperation("cleanup", { dir, store, candidate: undefined, expectedRun: manifest.runId }); }
    finally { restore(); }
  }
  const receipt = { passed: true, candidate, webDeployId: web.published_deploy.id, serviceDeployId: service.published_deploy.id,
    provider: "supabase-synthetic-s24", prismaManagedAuthorityProven: false, acceptance, blobCleanup: "verified-absent", runnerSeparatedFromWeb: true };
  await mkdir("output/capability-hosting", { recursive: true });
  await writeFile("output/capability-hosting/s24-acceptance.json", JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
}
void main().catch(error => { console.error(JSON.stringify({ passed: false, phase, code: error?.code ?? error?.name ?? "ERROR", detail: "Independent capability S24 operator failed; inspect owned manifests before retrying" })); process.exitCode = 1; });
