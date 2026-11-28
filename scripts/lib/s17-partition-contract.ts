import assert from "node:assert/strict";
import { assertWorkspaceAdministrationTestTarget } from "./workspace-administration-test-target";

export type S17Partition = "disclosure" | "cancellation" | "core";
export const S17_JOURNEY_MS = 12 * 60_000;
export const S17_HOSTED_MS = 16 * 60_000;
// Core includes proposal recovery, two closure revisions and final access denials.
// Hosted run reached those denials at 12m; retain 4m cleanup below the 30m site cap.
export const S17_CORE_JOURNEY_MS = 16 * 60_000;
export const S17_CORE_HOSTED_MS = 20 * 60_000;
export const partitionWorkspace = (run: string) => "s17-partition-" + run;
export const partitionFlags = ["TERRAQO_DISCOVERY_NEEDS_V1", "TERRAQO_CONTEXTUAL_MESSAGING_V1", "TERRAQO_COLLABORATION_V1",
  "TERRAQO_CLOSURE_V1", "TERRAQO_CERTIFICATE_DISCLOSURE_V1"] as const;

/** No dotenv, fallback identity, old fixture ID, wildcard pilot or recovery mode. */
export function assertS17Partition(env: Record<string, string | undefined>) {
  const partition = env.S17_ACCEPTANCE_PARTITION;
  assert.ok(partition === "disclosure" || partition === "cancellation" || partition === "core");
  const origin = env.S16_ORIGIN;
  assert.ok(origin && new URL(origin).origin === origin);
  const target = assertWorkspaceAdministrationTestTarget(env, origin);
  const run = env.S17_PARTITION_RUN;
  assert.ok(run && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(run));
  const workspace = partitionWorkspace(run);
  assert.equal(env.S17_PARTITION_CONFIRM, `${partition}/${run}`);
  assert.equal(env.S17_EXCLUSIVE_FIXTURE_WORKSPACE, workspace);
  assert.equal(env.TERRAQO_B5_PILOT_WORKSPACE_IDS, workspace);
  for (const flag of partitionFlags) assert.equal(env[flag], "true", flag);
  // Prevent routing priority from turning a partition request into another gate.
  for (const key of Object.keys(env)) if ((/^S\d+_.*(?:GATE|DIAGNOSTIC_TARGET|RECOVERY)$/.test(key) ||
    key === "S24_STAGING_RECOVER_INTERRUPTED") && key !== "S17_STAGING_DIAGNOSTIC_TARGET")
    assert.ok(env[key] === undefined || env[key] === "off", `Conflicting mode: ${key}`);
  const commit = env.S22_STAGING_CANDIDATE_SHA;
  assert.ok(commit && /^[a-f0-9]{40}$/.test(commit));
  if (target === "staging") {
    assert.equal(env.NETLIFY, "true");
    assert.equal(env.CONTEXT, "production");
    assert.equal(env.BRANCH, "codex/s22-evaluator-local");
    assert.equal(env.PLATFORM_STAGING_CLOUD_PHASE, "workspace-administration");
    assert.match(env.COMMIT_REF || "", /^[a-f0-9]{40}$/);
    assert.match(env.DEPLOY_ID || "", /^[a-f0-9]{24}$/);
    assert.match(env.S17_STAGING_DIAGNOSTIC_TARGET || "", /^[a-f0-9]{40}\/[a-f0-9]{24}$/);
  } else assert.ok(!env.S17_STAGING_DIAGNOSTIC_TARGET || env.S17_STAGING_DIAGNOSTIC_TARGET === "off");
  if (target === "staging") assert.equal(env.S22_STAGING_CANDIDATE_SHA, env.COMMIT_REF);
  const [servedCommit, servedDeployId] = target === "staging"
    ? env.S17_STAGING_DIAGNOSTIC_TARGET!.split("/") : [commit, undefined];
  return { partition: partition as S17Partition, origin, target, run, workspace, commit, servedCommit, servedDeployId,
    buildDeployId: env.DEPLOY_ID };
}
