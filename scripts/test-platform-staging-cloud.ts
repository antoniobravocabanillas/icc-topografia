import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { setEnvDefaults, type AuthConfig } from "@auth/core";
import { platformFlags } from "./lib/platform-staging-environment";
import { assertStagingCandidate, cloudFailureDiagnostic, stagingCloudBranch, stagingCloudEnvironment, stagingCloudGateEnvironment, stagingCloudOrigin, stagingCloudSite } from "./lib/platform-staging-cloud";

const head = "a".repeat(40);
const productionGuard = createRequire(import.meta.url)("../plugins/terraqo-staging-gate/production-environment.cjs") as {
  assertProductionEnvironment: (environment: Record<string, string | undefined>) => void;
  productionOrigins: Record<string, string>;
  productionSite: string;
};
const productionEnvironment = { ...productionGuard.productionOrigins, SITE_ID: productionGuard.productionSite,
  CONTEXT: "production", BRANCH: "codex/icc-production-preview", AUTH_TRUST_HOST: "true" };
productionGuard.assertProductionEnvironment(productionEnvironment);
// Exercise the installed Auth.js behavior so an empty override cannot silently
// pass the release gate and break both login providers and credentials.
const trustedAuth: AuthConfig = { providers: [] };
setEnvDefaults({ ...productionEnvironment, NODE_ENV: "production" }, trustedAuth);
assert.equal(trustedAuth.trustHost, true);
const emptyOverrideAuth: AuthConfig = { providers: [] };
setEnvDefaults({ ...productionEnvironment, NODE_ENV: "production", AUTH_URL: "" }, emptyOverrideAuth);
assert.equal(emptyOverrideAuth.trustHost, false);
for (const key of Object.keys(productionGuard.productionOrigins)) {
  for (const value of [stagingCloudOrigin, "", "https://secret:password@terraqoglobal.com", "https://terraqoglobal.com/redirect"]) {
    assert.throws(() => productionGuard.assertProductionEnvironment({ ...productionEnvironment, [key]: value }), (error: Error) => !error.message.includes(value || "secret"));
  }
}
for (const change of [{ AUTH_URL: "" }, { NEXTAUTH_URL: "" }, { AUTH_URL: stagingCloudOrigin }, { NEXTAUTH_URL: "https://portal.terraqoglobal.com" }, { AUTH_TRUST_HOST: "false" },
  { BRANCH: stagingCloudBranch }, { PLATFORM_STAGING_CONFIRM: "staging" }, { B5_GATE_DATABASE_URL: "secret" }, { TERRAQO_STAGING_MUTATING_TESTS: "synthetic" }]) {
  assert.throws(() => productionGuard.assertProductionEnvironment({ ...productionEnvironment, ...change }));
}
productionGuard.assertProductionEnvironment({ SITE_ID: stagingCloudSite, CONTEXT: "production" });
productionGuard.assertProductionEnvironment({ SITE_ID: productionGuard.productionSite, CONTEXT: "deploy-preview" });
const deployId = "b".repeat(24);
const env: NodeJS.ProcessEnv = {
  NODE_ENV: "production",
  NETLIFY: "true", SITE_ID: stagingCloudSite, CONTEXT: "production", BRANCH: stagingCloudBranch,
  COMMIT_REF: head, DEPLOY_ID: deployId, PLATFORM_STAGING_CANDIDATE_SHA: head,
  PLATFORM_STAGING_CLOUD_PHASE: "b1-b3", PLATFORM_STAGING_CLOUD_CONFIRM: "xbgyiwsojcnxyybpupmp:b1-b3:synthetic-only",
  PLATFORM_STAGING_CONFIRM: "staging", PLATFORM_STAGING_ALLOW_REMOTE: "true",
  PLATFORM_STAGING_DATABASE_PROVIDER: "supabase", PLATFORM_STAGING_RESOURCE_NAME: "Terraqo S24 Isolated Staging",
  PLATFORM_STAGING_SUPABASE_PROJECT_REF: "xbgyiwsojcnxyybpupmp", PLATFORM_STAGING_DATABASE_ROLE: "terraqo_staging_runtime",
  B5_GATE_DATABASE_URL: "postgresql://terraqo_staging_runtime.xbgyiwsojcnxyybpupmp:literal$VALUE%24%7BVALUE%7D@aws-1-sa-east-1.pooler.supabase.com:5432/postgres?schema=icc",
  B5_GATE_EXPECTED_DATABASE: "postgres", TERRAQO_EVIDENCE_ANALYSIS_PROVIDER: "off",
  TERRAQO_OAUTH_ENABLED: "false", TERRAQO_TRANSACTIONAL_EMAIL_ENABLED: "false",
  AUTH_SECRET: "synthetic-auth-only-00000000000000000001",
  EVIDENCE_ANALYSIS_DISPATCH_SECRET: "synthetic-dispatch-only-0000000000000001",
  TERRAQO_STAGING_DOCUMENT_CLEANUP_SECRET: "synthetic-document-only-0000000000000001",
  TERRAQO_STAGING_BILLING_RECONCILE_SECRET: "synthetic-billing-only-00000000000000001",
  PLATFORM_STAGING_ENABLED_FLAGS: platformFlags.slice(0, 4).join(","), PLATFORM_STAGING_ACTIVATION_CONFIRM: "cohort",
  NETLIFY_AUTH_TOKEN: "not-for-fixtures", DATABASE_URL: "not-the-authorized-database", CULQI_SECRET_KEY: "never-pass",
  NODE_OPTIONS: "--require unwanted", HTTPS_PROXY: "unwanted", PATH: "safe-path",
};
for (const [index, flag] of platformFlags.entries()) env[flag] = index < 4 ? "true" : "false";
for (const key of ["AUTH_URL", "NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_PORTAL_URL", "NEXT_PUBLIC_ADMIN_URL", "NEXT_PUBLIC_API_URL"]) env[key] = stagingCloudOrigin;
env.DATABASE_URL = env.B5_GATE_DATABASE_URL;
const target = stagingCloudEnvironment(env, head);
assert.deepEqual(target.gates, ["b1-b2", "b3"]);
const s24 = { ...env, TERRAQO_DISCOVERY_NEEDS_V1: "true", PLATFORM_STAGING_ENABLED_FLAGS: platformFlags.slice(0, 5).join(","), PLATFORM_STAGING_CLOUD_PHASE: "s24", PLATFORM_STAGING_CLOUD_CONFIRM: "xbgyiwsojcnxyybpupmp:s24:synthetic-only", TERRAQO_WORKSPACE_PUBLICATION_V1: "true" };
assert.deepEqual(stagingCloudEnvironment(s24, head).gates, ["s24"]);
assert.equal(stagingCloudEnvironment(s24, head).environment.TERRAQO_WORKSPACE_PUBLICATION_V1, "true");
assert.equal(stagingCloudGateEnvironment(stagingCloudEnvironment(s24, head).environment, "s24").TERRAQO_STAGING_MUTATING_TESTS, "xbgyiwsojcnxyybpupmp:s24-http-fixtures");
assert.throws(() => stagingCloudEnvironment({ ...s24, TERRAQO_WORKSPACE_PUBLICATION_V1: "false" }, head));
assert.throws(() => stagingCloudEnvironment({ ...env, TERRAQO_WORKSPACE_PUBLICATION_V1: "true" }, head));
assert.equal(target.environment.DATABASE_URL, env.B5_GATE_DATABASE_URL);
assert.equal(target.environment.AUTH_SECRET, env.AUTH_SECRET);
assert.equal(target.environment.PATH, "safe-path");
for (const key of ["NETLIFY_AUTH_TOKEN", "CULQI_SECRET_KEY", "NODE_OPTIONS", "HTTPS_PROXY", "COMMIT_REF"]) assert.equal(target.environment[key], undefined);

const rejected: Record<string, string>[] = [
  { SITE_ID: "2d38524a-44f9-4473-8a1f-9270e03bc2bf" }, { BRANCH: "codex/icc-production-preview" },
  { CONTEXT: "deploy-preview" }, { NETLIFY: "false" }, { COMMIT_REF: "c".repeat(40) },
  { PLATFORM_STAGING_CANDIDATE_SHA: "c".repeat(40) }, { DEPLOY_ID: "" },
  { PLATFORM_STAGING_CLOUD_PHASE: "constructor" }, { PLATFORM_STAGING_CLOUD_CONFIRM: "" },
  { DATABASE_URL: "different-runtime-database" }, { DIRECT_URL: "different-direct-database" },
  { AUTH_URL: "https://admin.terraqoglobal.com" }, { PLATFORM_STAGING_DATABASE_ROLE: "postgres" },
  { B5_GATE_DATABASE_URL: env.B5_GATE_DATABASE_URL!.replace("xbgyiwsojcnxyybpupmp", "aaaaaaaaaaaaaaaaaaaa") },
  { TERRAQO_OAUTH_ENABLED: "true" }, { TERRAQO_TRANSACTIONAL_EMAIL_ENABLED: "true" },
  { TERRAQO_EVIDENCE_ANALYSIS_PROVIDER: "groq" }, { TERRAQO_B5_PILOT_WORKSPACE_IDS: "cm00000000000000000000001" },
];
for (const change of rejected) assert.throws(() => stagingCloudEnvironment({ ...env, ...change }, head));
assert.throws(() => stagingCloudEnvironment(env, "short"));
for (const gate of target.gates) {
  const child = stagingCloudGateEnvironment(target.environment, gate);
  assert.equal(child.TERRAQO_STAGING_MUTATING_TESTS, `xbgyiwsojcnxyybpupmp:${gate === "b3" ? "b3" : "b1-b2"}-http-fixtures`);
  assert.equal(child.TERRAQO_STAGING_B5_PROVIDER_TESTS, "");
}
assert.throws(() => stagingCloudGateEnvironment(target.environment, "constructor"));
const b4: NodeJS.ProcessEnv = { ...env, PLATFORM_STAGING_CLOUD_PHASE: "b4", PLATFORM_STAGING_CLOUD_CONFIRM: "xbgyiwsojcnxyybpupmp:b4:synthetic-only",
  PLATFORM_STAGING_ENABLED_FLAGS: platformFlags.slice(0, 8).join(","),
  TERRAQO_B5_PILOT_WORKSPACE_IDS: "cm00000000000000000000001", PLATFORM_STAGING_PILOT_WORKSPACE_IDS: "cm00000000000000000000001" };
for (const [index, flag] of platformFlags.entries()) b4[flag] = index < 8 ? "true" : "false";
assert.deepEqual(stagingCloudEnvironment(b4, head).gates, ["b4", "b5-readiness"]);
const b5: NodeJS.ProcessEnv = { ...b4,
  PLATFORM_STAGING_CLOUD_PHASE: "b5-enabled",
  PLATFORM_STAGING_CLOUD_CONFIRM: "xbgyiwsojcnxyybpupmp:b5-enabled:synthetic-only",
  PLATFORM_STAGING_ENABLED_FLAGS: platformFlags.join(","),
  TERRAQO_EVIDENCE_ANALYSIS_V1: "true", TERRAQO_EVIDENCE_ANALYSIS_PROVIDER: "groq",
  PLATFORM_STAGING_PROVIDER_CONFIRM: "groq", GROQ_API_KEY: "gsk_synthetic_fixture_only_000000000000000000000000",
};
assert.deepEqual(stagingCloudEnvironment(b5, head).gates, ["b5-dispatch"]);
for (const changes of [
  { TERRAQO_EVIDENCE_ANALYSIS_V1: "false" },
  { TERRAQO_B5_PILOT_WORKSPACE_IDS: "*" },
  { PLATFORM_STAGING_CLOUD_CONFIRM: "xbgyiwsojcnxyybpupmp:b5-dispatch:synthetic-only" },
  { TERRAQO_EVIDENCE_ANALYSIS_PROVIDER: "off" },
]) assert.throws(() => stagingCloudEnvironment({ ...b5, ...changes }, head));

const marker = { siteId: stagingCloudSite, commit: head, deployId };
assertStagingCandidate(marker, { commit: head, deployId });
for (const wrong of [{ ...marker, commit: "c".repeat(40) }, { ...marker, deployId: "d".repeat(24) }, { ...marker, siteId: "other" }, { ...marker, extra: true }]) assert.throws(() => assertStagingCandidate(wrong, { commit: head, deployId }));
const diagnostic = cloudFailureDiagnostic(`secret ${env.B5_GATE_DATABASE_URL} password session=private\nTimeoutError ERR_ASSERTION\nat test-platform-staging-b3-http.ts:220:5`);
assert.deepEqual(diagnostic, { locations: ["test-platform-staging-b3-http.ts:220:5"], codes: ["TimeoutError", "ERR_ASSERTION"] });
assert.equal(JSON.stringify(diagnostic).includes("private"), false);
assert.deepEqual(cloudFailureDiagnostic("El worker termino en SOURCE_REVOKED/SOURCE_REVOKED. private-token"), { locations: [], codes: ["SOURCE_REVOKED"] });

assert.deepEqual(cloudFailureDiagnostic("secret=private at s24-acceptance.ts:109:15 at s24-readers.ts:26:8"),
  { locations: ["s24-acceptance.ts:109:15", "s24-readers.ts:26:8"], codes: [] });

async function verifyPluginHooks() {
  let spawns = 0;
  const runners: string[] = [];
  let failures = 0;
  const pluginProcess = { env: { SITE_ID: "production", PLATFORM_STAGING_CLOUD_CONFIRM: "" }, execPath: "node", cwd: () => "/repo" };
  const pluginModule = { exports: {} as { onPreBuild: (context: unknown) => void; onSuccess: (context: unknown) => void } };
  runInNewContext(readFileSync("plugins/terraqo-staging-gate/index.cjs", "utf8"), {
    module: pluginModule, process: pluginProcess,
    require: (name: string) => {
      if (name === "./production-environment.cjs") return productionGuard;
      if (name === "node:child_process") return { spawnSync: () => ({ status: 0 }) };
      if (name === "./safe-progress.cjs") return { runWithSafeProgress: async (_file: string, args: string[]) => {
        spawns++;
        runners.push(args[2]);
        return { status: 0, stdout: "", stderr: "" };
      } };
      return { resolve: (value: string) => value };
    },
  });
  const context = { utils: { status: { show: () => {} }, build: { failBuild: () => { failures++; } } } };
  await pluginModule.exports.onPreBuild(context); await pluginModule.exports.onSuccess(context);
  assert.equal(spawns, 0);
  pluginProcess.env.PLATFORM_STAGING_CLOUD_CONFIRM = "misconfigured";
  await pluginModule.exports.onPreBuild(context);
  assert.equal(failures, 1); assert.equal(spawns, 0);
  pluginProcess.env.SITE_ID = stagingCloudSite;
  await pluginModule.exports.onPreBuild(context); await pluginModule.exports.onSuccess(context);
  assert.equal(spawns, 2);
  Object.assign(pluginProcess.env, productionEnvironment, { PLATFORM_STAGING_CLOUD_CONFIRM: "" });
  await pluginModule.exports.onPreBuild(context);
  assert.equal(failures, 1); assert.equal(spawns, 2);
  Object.assign(pluginProcess.env, { NEXT_PUBLIC_PORTAL_URL: stagingCloudOrigin });
  await pluginModule.exports.onPreBuild(context);
  assert.equal(failures, 2); assert.equal(spawns, 2);
  assert.throws(() => productionGuard.assertProductionEnvironment({ ...productionEnvironment, ATTENTION_STAGING_CANDIDATE_SHA: "synthetic" }));
  assert.throws(() => productionGuard.assertProductionEnvironment({ ...productionEnvironment, TERRAQO_ATTENTION_STAGING_CONFIRM: "synthetic" }));
  Object.assign(pluginProcess.env, { SITE_ID: stagingCloudSite, PLATFORM_STAGING_CLOUD_PHASE: "customer-attention" });
  await pluginModule.exports.onPreBuild(context);
  assert.equal(runners.at(-1), "scripts/run-customer-attention-staging.ts");
  Object.assign(pluginProcess.env, { PLATFORM_STAGING_CLOUD_PHASE: "workspace-administration", S24_STAGING_DIAGNOSTIC_TARGET: head + "/" + deployId });
  let cancelled = 0;
  await pluginModule.exports.onPreBuild({ utils: { build: { cancelBuild: () => { cancelled++; } } } });
  assert.equal(cancelled, 1);
  Object.assign(pluginProcess.env, { S24_STAGING_DIAGNOSTIC_TARGET: "off", S19_STAGING_DIAGNOSTIC_TARGET: head + "/" + deployId });
  await pluginModule.exports.onPreBuild({ utils: { build: { cancelBuild: () => { cancelled++; } } } });
  assert.equal(cancelled, 2, "Successful S19 diagnostic must cancel before rebuilding or publishing");
  Object.assign(pluginProcess.env, { S19_STAGING_DIAGNOSTIC_TARGET: "off" });
  Object.assign(pluginProcess.env, { PLATFORM_STAGING_CLOUD_PHASE: "b4", S24_STAGING_DIAGNOSTIC_TARGET: "off" });
  await pluginModule.exports.onPreBuild(context);
  assert.equal(runners.at(-1), "scripts/run-platform-staging-cloud.ts");
  console.log("Staging cloud contract PASS: exact site/branch/commit/deploy, per-phase consent, isolated credentials, candidate readback and production destination guard.");
}

void verifyPluginHooks().catch(error => { console.error(error); process.exitCode = 1; });

const s23 = { ...env, PLATFORM_STAGING_CLOUD_PHASE: "s23", PLATFORM_STAGING_CLOUD_CONFIRM: "xbgyiwsojcnxyybpupmp:s23:synthetic-only", TERRAQO_SELECTION_ACCESS_REQUESTS_V1: "true" };
assert.deepEqual(stagingCloudEnvironment(s23, head).gates, ["s23"]);
assert.throws(() => stagingCloudEnvironment({ ...s23, TERRAQO_SELECTION_ACCESS_REQUESTS_V1: "false" }, head));
assert.throws(() => stagingCloudEnvironment({ ...env, TERRAQO_SELECTION_ACCESS_REQUESTS_V1: "true" }, head));
