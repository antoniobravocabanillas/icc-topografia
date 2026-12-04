import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { requestSignature, serviceOrigin } from "../lib/capability/transport";

const siteId = "3f04600d-561a-4843-a662-82cb417d1170";
const root = process.cwd();
const privateDirectory = path.join(root, ".netlify/capability-operator");
let phase = "arguments";
function decrypt(name: string) {
  const file = path.join(privateDirectory, name).replaceAll("'", "''");
  // Secrets cross this subprocess boundary only through captured stdout; never
  // the terminal, arguments, log files or an application environment.
  return execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `$ErrorActionPreference='Stop'; $s=(Get-Content -LiteralPath '${file}' -Raw).Trim() | ConvertTo-SecureString; [Console]::Write(([Net.NetworkCredential]::new('',$s)).Password)`],
  { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 15000 });
}
async function main() {
  const [deployId, candidate] = process.argv.slice(2);
  assert.match(deployId ?? "", /^[a-f0-9]{24}$/);
  assert.match(candidate ?? "", /^[a-f0-9]{40}$/);
  assert.equal(process.argv.length, 4);
  phase = "operator-config";
  const config = JSON.parse(await readFile(path.join(process.env.APPDATA!, "netlify/Config/config.json"), "utf8"));
  const token = config.users[config.userId].auth.token;
  const api = async (resource: string) => {
    const response = await fetch("https://api.netlify.com/api/v1/" + resource, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    assert.equal(response.status, 200);
    return response.json();
  };
  phase = "site";
  const site = await api("sites/" + siteId);
  assert.equal(site.name, "terraqo-s24-cap-svc-20261203");
  assert.equal(site.published_deploy.id, deployId);
  assert.equal(site.has_password, true);
  assert.equal(site.password_context, "all");
  phase = "remote-marker";
  const markerFile = await api(`sites/${siteId}/files/__terraqo_capability_candidate.json`);
  assert.equal(site.published_deploy.commit_ref, candidate);
  assert.equal(markerFile.sha, createHash("sha1").update(JSON.stringify({ mode: "service", siteId, commit: candidate })).digest("hex"));
  phase = "trial-values";
  const decryptedTrial = decrypt("service-trial.dpapi").replace(/^\uFEFF/, "");
  const trial = JSON.parse(decryptedTrial);
  const password = decrypt("site-password.dpapi");
  phase = "perimeter-login";
  const login = await fetch(serviceOrigin, { method: "POST", body: new URLSearchParams({ password }), redirect: "manual", signal: AbortSignal.timeout(20000) });
  assert.equal(login.status, 302);
  const cookie = login.headers.getSetCookie().find(value => value.startsWith(siteId + "="))?.split(";")[0];
  assert.ok(cookie);
  phase = "admission-denials";
  const checks: { path: string; identity: string; status: number }[] = [];
  const failures: string[] = [];
  for (const pathname of ["/api/health", "/api/auth/session", "/api/admin/users", "/api/native/bootstrap",
    "/.netlify/functions/___netlify-server-handler", "/.netlify/functions/___netlify-server-handler/api/health",
    "/.netlify/functions/billing-reconcile", "/.netlify/functions/evidence-analysis-background"]) {
    for (const identity of ["anonymous", "platform-cookie"] as const) {
      const response = await fetch(serviceOrigin + pathname, { headers: identity === "platform-cookie" ? { Cookie: cookie } : {}, redirect: "manual", signal: AbortSignal.timeout(20000) });
      checks.push({ path: pathname, identity, status: response.status });
      const expected = identity === "anonymous" ? [401] : pathname.startsWith("/.netlify/functions/") && !pathname.includes("___netlify-server-handler") ? [403, 404] : [404];
      if (!expected.includes(response.status)) failures.push(`Unexpected admission for ${pathname} ${identity}: ${response.status}`);
    }
  }
  phase = "signed-health";
  const request = new Request(serviceOrigin + "/api/health", { headers: { Cookie: cookie, Accept: "*/*" } });
  const time = String(Date.now());
  request.headers.set("x-terraqo-signed-at", time);
  request.headers.set("x-terraqo-signature", await requestSignature(trial.TERRAQO_CAPABILITY_TRANSPORT_KEY, "service.health", time, request, new ArrayBuffer(0)));
  const response = await fetch(request, { redirect: "manual", signal: AbortSignal.timeout(20000) });
  checks.push({ path: "/api/health", identity: "platform-cookie-and-signed-operation", status: response.status });
  const diagnosticBody = await response.clone().text();
  console.log(JSON.stringify({ phase: "signed-health", status: response.status,
    capabilityCheck: response.headers.get("x-terraqo-capability-check"), contentType: response.headers.get("content-type"),
    bodyKind: /^\s*[{[]/.test(diagnosticBody) ? "json" : /__NEXT_DATA__|next-error|__next_error__/.test(diagnosticBody) ? "next-html" : /netlify/i.test(diagnosticBody) ? "netlify-html" : diagnosticBody.length === 0 ? "empty" : "other",
    bodyLength: diagnosticBody.length }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
  const bad = new Headers(request.headers); bad.set("x-terraqo-signature", "0".repeat(64));
  const denied = await fetch(request.url, { headers: bad, redirect: "manual", signal: AbortSignal.timeout(20000) });
  checks.push({ path: "/api/health", identity: "platform-cookie-and-invalid-signature", status: denied.status });
  assert.equal(denied.status, 404);
  const current = await api("sites/" + siteId);
  assert.equal(current.published_deploy.id, deployId);
  const receipt = { passed: failures.length === 0, checkedAt: new Date().toISOString(), siteId, deployId, candidate,
    provenance: "Netlify published-file SHA1 equals local commit marker", databaseQueriesPerformed: false, databaseCredentials: "synthetic-invalid", checks, failures };
  await mkdir("output/capability-hosting", { recursive: true });
  await writeFile("output/capability-hosting/service-trial.json", JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
  assert.deepEqual(failures, [], "Some deployed admission controls failed");
}
void main().catch(error => { console.error(JSON.stringify({ passed: false, phase, code: error?.code ?? error?.name ?? "ERROR", message: error instanceof assert.AssertionError ? error.message : "Service admission probe failed" })); process.exitCode = 1; });
