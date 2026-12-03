import assert from "node:assert/strict";
import { platformFlags } from "./platform-staging-environment";
import { stagingRunnerEnvironmentFromValues, stagingRunnerKeys } from "./platform-staging-runner";

export const stagingCloudSite = "7b506f91-79df-4df2-a8ae-c9a745b4df36";
export const stagingCloudBranch = "codex/s24-isolated-20261201";
export const stagingCloudOrigin = "https://terraqo-s24-isolated-20261201.netlify.app";
const project = "xbgyiwsojcnxyybpupmp";
const pilot = "cm00000000000000000000001";
export const cloudPhases = {
  "b1-b3": ["b1-b2", "b3"],
  s24: ["s24"],
  s23: ["s23"],
  b4: ["b4", "b5-readiness"],
  "b5-dispatch": ["b5-dispatch"],
  "b5-enabled": ["b5-dispatch"],
} as const;

export function stagingCloudEnvironment(source: NodeJS.ProcessEnv, head: string) {
  assert.equal(source.NETLIFY, "true", "Solo se admite el build remoto de Netlify.");
  assert.equal(source.SITE_ID, stagingCloudSite, "Site ID ajeno a staging.");
  assert.equal(source.CONTEXT, "production", "El contexto debe ser el principal del sitio aislado.");
  assert.equal(source.BRANCH, stagingCloudBranch, "Rama ajena al candidato de staging.");
  assert.match(head, /^[a-f0-9]{40}$/, "Falta el commit completo del checkout.");
  assert.equal(source.COMMIT_REF, head, "El checkout no coincide con el build.");
  assert.equal(source.PLATFORM_STAGING_CANDIDATE_SHA, head, "El candidato no esta autorizado.");
  assert.match(source.DEPLOY_ID ?? "", /^[a-f0-9]{24}$/, "Falta el identificador del deploy.");
  const phase = source.PLATFORM_STAGING_CLOUD_PHASE ?? "";
  assert.ok(Object.hasOwn(cloudPhases, phase), "Fase remota no permitida.");
  assert.equal(source.PLATFORM_STAGING_CLOUD_CONFIRM, `${project}:${phase}:synthetic-only`, "Falta consentimiento de fixtures para esta fase.");
  const selectedPhase = phase as keyof typeof cloudPhases;
  const values = Object.fromEntries(stagingRunnerKeys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
  const environment = stagingRunnerEnvironmentFromValues(values, source);
  assert.equal(source.DATABASE_URL, environment.DATABASE_URL, "La aplicacion y los fixtures deben usar la misma base aislada.");
  if (source.DIRECT_URL) assert.equal(source.DIRECT_URL, environment.DATABASE_URL, "DIRECT_URL no corresponde al destino aislado.");
  const analysisEnabled = selectedPhase === "b5-enabled";
  const expectedFlags = analysisEnabled ? platformFlags : selectedPhase === "s24" ? platformFlags.slice(0, 5) : selectedPhase === "b1-b3" || selectedPhase === "s23" ? platformFlags.slice(0, 4) : platformFlags.slice(0, 8);
  assert.equal(environment.TERRAQO_WORKSPACE_PUBLICATION_V1 ?? "false", selectedPhase === "s24" ? "true" : "false", "S24 requires its own isolated phase.");
  assert.equal(environment.TERRAQO_SELECTION_ACCESS_REQUESTS_V1 ?? "false", selectedPhase === "s23" ? "true" : "false", "S23 requires its own isolated phase.");
  assert.equal(environment.PLATFORM_STAGING_ENABLED_FLAGS, expectedFlags.join(","), "Los flags deben coincidir con la fase remota.");
  assert.equal(environment.TERRAQO_EVIDENCE_ANALYSIS_V1, analysisEnabled ? "true" : "false");
  assert.equal(environment.TERRAQO_B5_PILOT_WORKSPACE_IDS ?? "", selectedPhase === "b4" || analysisEnabled ? pilot : "");
  assert.equal(environment.TERRAQO_EVIDENCE_ANALYSIS_PROVIDER, selectedPhase === "b5-dispatch" || analysisEnabled ? "groq" : "off");
  return { environment, phase: selectedPhase, gates: cloudPhases[selectedPhase], commit: head, deployId: source.DEPLOY_ID! };
}

export function stagingCloudGateEnvironment(environment: NodeJS.ProcessEnv, gate: string) {
  const consent: Record<string, string> = {
    "b1-b2": "b1-b2-http-fixtures", b3: "b3-http-fixtures", b4: "b4-http-fixtures",
    s24: "s24-http-fixtures",
    s23: "s23-http-fixtures",
    "b5-readiness": "b5-http-readiness-fixtures", "b5-dispatch": "b5-synthetic-fixtures",
  };
  assert.ok(Object.hasOwn(consent, gate));
  return { ...environment, TERRAQO_STAGING_MUTATING_TESTS: `${project}:${consent[gate]}`,
    TERRAQO_STAGING_B5_PROVIDER_TESTS: gate === "b5-dispatch" ? `${project}:b5-provider-dispatch-fixtures` : "" };
}

export function assertStagingCandidate(actual: unknown, expected: { commit: string; deployId: string }) {
  assert.deepEqual(actual, { siteId: stagingCloudSite, commit: expected.commit, deployId: expected.deployId }, "El sitio servido no corresponde a este build de staging.");
}

// Child assertions may contain synthetic passwords, session tokens or DB URLs.
// Emit only structural diagnostics, never raw stdout/stderr or error messages.
export function cloudFailureDiagnostic(output: string) {
  return {
    locations: [...new Set(output.match(/(?:s24-acceptance|s24-readers|s24-cleanup|hosted-public-archive|hosted-public-work-case|test-platform-staging-[a-z0-9-]+|run-platform-staging-cloud|platform-staging-cloud|platform-staging-runner|platform-staging-environment)\.ts:\d+:\d+/g) ?? [])].slice(0, 6),
    codes: [...new Set(output.match(/\b(?:P\d{4}|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ERR_ASSERTION|TimeoutError|AbortError|ECONNRESET|UND_ERR_SOCKET|PrismaClientInitializationError|SOURCE_REVOKED|SCOPE_REVOKED|PROVIDER_NOT_CONFIGURED|PROVIDER_CONTRACT_REJECTED|PROVIDER_UNAVAILABLE|INVALID_ANALYSIS_SCHEMA|MALFORMED_PROVIDER_OUTPUT|ANALYSIS_FAILED)\b/g) ?? [])].slice(0, 6),
  };
}
