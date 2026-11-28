import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assertS17Partition, partitionFlags, partitionWorkspace, S17_JOURNEY_MS, S17_HOSTED_MS, S17_CORE_JOURNEY_MS, S17_CORE_HOSTED_MS } from "./lib/s17-partition-contract";
const run = randomUUID();
const env = { DATABASE_URL: "postgresql://terraqo_s22_test:synthetic@127.0.0.1:5432/postgres?schema=icc",
  TERRAQO_LOCAL_S22_TEST: "synthetic-only", TERRAQO_WORKSPACE_INVITATIONS_V1: "true", TERRAQO_TRANSACTIONAL_EMAIL_ENABLED: "false",
  S16_ORIGIN: "http://127.0.0.1:3000", S17_ACCEPTANCE_PARTITION: "core", S17_PARTITION_RUN: run,
  S17_PARTITION_CONFIRM: `core/${run}`, S17_EXCLUSIVE_FIXTURE_WORKSPACE: partitionWorkspace(run),
  TERRAQO_B5_PILOT_WORKSPACE_IDS: partitionWorkspace(run), S22_STAGING_CANDIDATE_SHA: "a".repeat(40),
  ...Object.fromEntries(partitionFlags.map(flag => [flag, "true"])) };
assert.equal(assertS17Partition(env).partition, "core");
for (const override of [{ S17_PARTITION_CONFIRM: `disclosure/${run}` }, { TERRAQO_B5_PILOT_WORKSPACE_IDS: "*" },
  { S16_COLLABORATION_GATE: "synthetic-only" }, { S17_STAGING_DIAGNOSTIC_TARGET: "a".repeat(40) + "/" + "b".repeat(24) },
  { DATABASE_URL: env.DATABASE_URL.replace("127.0.0.1", "remote.invalid") }])
  assert.throws(() => assertS17Partition({ ...env, ...override }));
assert.equal(S17_JOURNEY_MS, 720_000); assert.equal(S17_HOSTED_MS, 960_000);
assert.equal(S17_CORE_JOURNEY_MS, 960_000); assert.equal(S17_CORE_HOSTED_MS, 1_200_000);
assert.ok(S17_CORE_HOSTED_MS - S17_CORE_JOURNEY_MS >= 4 * 60_000);
assert.ok(S17_CORE_HOSTED_MS < 30 * 60_000);
console.log("PASS core exact identity, conflict rejection, 16m/20m core and unchanged 12m/16m follow-up budgets");
