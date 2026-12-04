import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import policy from "./lib/capability-hosting.cjs";

// Triggers only a pinned Git build. Secret installation and acceptance are
// separate operator steps. Durable intent prevents retrying an unknown POST.
async function main() {
  const [mode, candidate, phase] = process.argv.slice(2);
  assert.equal(process.argv.length, 5);
  assert.ok(["web", "service"].includes(mode));
  assert.ok(["trial", "runtime"].includes(phase));
  assert.match(candidate ?? "", /^[a-f0-9]{40}$/);
  assert.ok(!process.env.NETLIFY && !process.env.CI);
  const siteId = mode === "web" ? policy.WEB_SITE_ID : policy.SERVICE_SITE_ID;
  const ref = `refs/heads/${policy.CAPABILITY_BRANCH}`;
  assert.equal(execFileSync("git", ["ls-remote", "--exit-code", "--refs", "origin", ref], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim(), `${candidate}\t${ref}`);
  const config = JSON.parse(await readFile(path.join(process.env.APPDATA, "netlify/Config/config.json"), "utf8"));
  const token = config.users[config.userId]?.auth?.token;
  assert.ok(token);
  const api = async (resource, init = {}) => {
    const response = await fetch("https://api.netlify.com/api/v1/" + resource, { ...init,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(30000) });
    assert.ok(response.ok, "Netlify operator request rejected");
    return response.json();
  };
  const site = await api("sites/" + siteId);
  assert.equal(site.account_id, "644eb8d7215501088f6b8153");
  assert.equal(site.build_settings.repo_path, "antoniobravocabanillas/icc-topografia");
  assert.equal(site.build_settings.repo_branch, policy.CAPABILITY_BRANCH);
  assert.equal(site.ssl_url, mode === "web" ? policy.WEB_ORIGIN : policy.SERVICE_ORIGIN);
  const entries = await api(`accounts/${site.account_id}/env?site_id=${siteId}`);
  const env = Object.fromEntries(entries.map(row => [row.key, row.values.find(value => value.context === "production")?.value ?? row.values.find(value => value.context === "all")?.value]));
  if (mode === "web") policy.assertWebEnvironment(env, { remote: true });
  else {
    assert.equal(site.has_password, true);
    assert.equal(site.password_context, "all");
    policy.assertServiceEnvironment({ ...env, SITE_ID: siteId });
  }
  const directory = path.resolve(".netlify/capability-operator");
  await mkdir(directory, { recursive: true });
  const receiptPath = path.join(directory, `deploy-${mode}-${phase}-${candidate}.json`);
  const lockPath = path.join(directory, `deploy-${mode}.lock`);
  const lock = await open(lockPath, "wx", 0o600);
  try {
    let previous;
    try { previous = JSON.parse(await readFile(receiptPath, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
    if (previous) {
      assert.equal(previous.siteId, siteId);
      assert.equal(previous.candidate, candidate);
      assert.ok(previous.deployId, "Previous build request has unknown outcome; inspect Netlify before any retry");
      const deployment = await api("deploys/" + previous.deployId);
      assert.equal(deployment.site_id, siteId);
      console.log(JSON.stringify({ ...previous, state: deployment.state, actualCommit: deployment.commit_ref, reused: true }));
      return;
    }
    const intent = { siteId, mode, phase, candidate, requestedAt: new Date().toISOString(), state: "request-outcome-unknown" };
    await writeFile(receiptPath, JSON.stringify(intent), { flag: "wx", mode: 0o600, flush: true });
    const build = await api(`sites/${siteId}/builds`, { method: "POST", body: JSON.stringify({ branch: policy.CAPABILITY_BRANCH, clear_cache: false, title: `Capability ${mode} ${phase} ${candidate.slice(0, 7)}` }) });
    const receipt = { ...intent, state: "requested", buildId: build.id, deployId: build.deploy_id };
    assert.match(receipt.deployId ?? "", /^[a-f0-9]{24}$/);
    const temp = receiptPath + ".tmp";
    await writeFile(temp, JSON.stringify(receipt), { flag: "wx", mode: 0o600, flush: true });
    await rename(temp, receiptPath);
    console.log(JSON.stringify(receipt));
  } finally { await lock.close(); await unlink(lockPath); }
}
void main().catch(error => { console.error(JSON.stringify({ passed: false, code: error?.code ?? error?.name ?? "ERROR", detail: "Isolated deployment operator stopped; inspect its durable intent before retrying" })); process.exitCode = 1; });
