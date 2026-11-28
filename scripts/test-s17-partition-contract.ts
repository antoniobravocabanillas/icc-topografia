import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assertS17Partition, partitionFlags, partitionWorkspace, S17_HOSTED_MS, S17_JOURNEY_MS } from "./lib/s17-partition-contract";
const run = randomUUID(), origin = "http://127.0.0.1:3000";
const env = { DATABASE_URL: "postgresql://terraqo_s22_test:synthetic@127.0.0.1:5432/postgres?schema=icc",
  TERRAQO_LOCAL_S22_TEST: "synthetic-only", TERRAQO_WORKSPACE_INVITATIONS_V1: "true", TERRAQO_TRANSACTIONAL_EMAIL_ENABLED: "false",
  S16_ORIGIN: origin, S17_ACCEPTANCE_PARTITION: "disclosure", S17_PARTITION_RUN: run,
  S17_PARTITION_CONFIRM: `disclosure/${run}`, S17_EXCLUSIVE_FIXTURE_WORKSPACE: partitionWorkspace(run),
  TERRAQO_B5_PILOT_WORKSPACE_IDS: partitionWorkspace(run), S22_STAGING_CANDIDATE_SHA: "a".repeat(40),
  ...Object.fromEntries(partitionFlags.map(flag => [flag, "true"])) };
assert.equal(assertS17Partition(env).partition, "disclosure");
assert.equal(assertS17Partition({ ...env, S17_ACCEPTANCE_PARTITION: "cancellation", S17_PARTITION_CONFIRM: `cancellation/${run}` }).partition, "cancellation");
for (const override of [
  { S17_ACCEPTANCE_PARTITION: "full" }, { S17_PARTITION_RUN: "existing" }, { S17_PARTITION_CONFIRM: "yes" },
  { S17_EXCLUSIVE_FIXTURE_WORKSPACE: "s13-need-existing" }, { TERRAQO_B5_PILOT_WORKSPACE_IDS: "*" },
  { TERRAQO_B5_PILOT_WORKSPACE_IDS: partitionWorkspace(run) + ",original" },
  { S20_OWNED_RECOVERY: "clean" }, { S16_COLLABORATION_GATE: "synthetic-only" }, { S18_STAGING_GATE: "preflight" },
  { S20_STAGING_DIAGNOSTIC_TARGET: "a".repeat(40) + "/" + "b".repeat(24) },
  { S17_STAGING_DIAGNOSTIC_TARGET: "a".repeat(40) + "/" + "b".repeat(24) },
  { DATABASE_URL: env.DATABASE_URL.replace("127.0.0.1", "remote.invalid") },
  { S16_ORIGIN: "https://production.invalid" }, { TERRAQO_TRANSACTIONAL_EMAIL_ENABLED: "true" },
  ...partitionFlags.map(flag => ({ [flag]: "false" })),
]) assert.throws(() => assertS17Partition({ ...env, ...override }));
assert.ok(S17_JOURNEY_MS + 180_000 < S17_HOSTED_MS);
console.log("PASS S17 partition contract: exact fresh identity, pilot, flags, conflicts, loopback and budget");
