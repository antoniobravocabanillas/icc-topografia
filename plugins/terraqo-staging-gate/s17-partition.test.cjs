/* eslint-disable @typescript-eslint/no-require-imports -- Tests the CommonJS Netlify hook without provider access. */
const assert = require("node:assert/strict");
const { test } = require("node:test");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runWithSafeProgress } = require("./safe-progress.cjs");
const run = "11111111-1111-4111-8111-111111111111";
const env = { SITE_ID: "7b506f91-79df-4df2-a8ae-c9a745b4df36", PLATFORM_STAGING_CLOUD_PHASE: "workspace-administration",
  S17_ACCEPTANCE_PARTITION: "disclosure", S17_PARTITION_RUN: run, COMMIT_REF: "a".repeat(40), DEPLOY_ID: "b".repeat(24),
  S17_STAGING_DIAGNOSTIC_TARGET: "c".repeat(40) + "/" + "d".repeat(24), S17_EXCLUSIVE_FIXTURE_WORKSPACE: "s17-partition-" + run };
const receipt = { gate: "s17-partition", passed: true, partition: "disclosure", run, target: "staging",
  buildCommit: env.COMMIT_REF, buildDeployId: env.DEPLOY_ID, servedCommit: "c".repeat(40), servedDeployId: "d".repeat(24),
  workspace: env.S17_EXCLUSIVE_FIXTURE_WORKSPACE, fullFlowEquivalent: false, fixture: "fresh-seeded-accepted-provenance",
  cleanup: "independent-readback", elapsedMs: 1000 };

test("partition hook cancels only after exact single final receipt; no publication or fallback", async () => {
  const source = readFileSync(join(__dirname, "index.cjs"), "utf8");
  for (const [status, value, expected] of [
    [0, receipt, "cancel"], [7, receipt, "fail"], [null, receipt, "fail"], [0, null, "fail"],
    [0, { ...receipt, cleanup: "failed" }, "fail"], [0, { ...receipt, servedCommit: "e".repeat(40) }, "fail"],
    [0, { ...receipt, fullFlowEquivalent: true }, "fail"], [0, { ...receipt, buildDeployId: "f".repeat(24) }, "fail"],
    [0, { ...receipt, partition: "cancellation" }, "fail"], [0, { ...receipt, elapsedMs: 960_000 }, "fail"],
    [0, [receipt, receipt], "fail"],
  ]) {
    const calls = [];
    const context = { module: { exports: {} }, console: { log: () => {} },
      process: { execPath: process.execPath, cwd: () => __dirname, env },
      require: name => {
        if (name === "node:child_process") return { spawnSync: () => ({ status: 0 }) };
        if (name === "./production-environment.cjs") return { assertProductionEnvironment: () => {} };
        if (name === "./safe-progress.cjs") return { runWithSafeProgress: async (_c, _a, options) => {
          assert.equal(options.timeout, 960_000); assert.equal(options.shell, false);
          return { status, stdout: (Array.isArray(value) ? value : [value]).map(v => JSON.stringify(v || {})).join("\n"), stderr: "" };
        } };
        return require(name);
      } };
    vm.runInNewContext(source, context);
    await context.module.exports.onPreBuild({ utils: { build: {
      failBuild: () => calls.push("fail"), cancelBuild: () => calls.push("cancel"),
    } } });
    assert.deepEqual(calls, [expected]);
  }
});

test("partition final streams only safe identity and bounded coverage, never secret fields", async () => {
  const lines = [];
  const result = await runWithSafeProgress(process.execPath, ["-e", `console.log(${JSON.stringify(JSON.stringify({ ...receipt, password: "SECRET", artifactDir: "PRIVATE" }))})`],
    { timeout: 5000, shell: false }, { emit: line => lines.push(line) });
  assert.equal(result.status, 0); assert.equal(lines.length, 1);
  const actual = JSON.parse(lines[0]);
  assert.equal(actual.passed, true); assert.equal(actual.fullFlowEquivalent, false);
  for (const key of ["partition", "run", "buildCommit", "servedCommit", "buildDeployId", "servedDeployId", "cleanup"])
    assert.equal(actual[key], receipt[key]);
  assert.ok(!lines[0].includes("SECRET") && !lines[0].includes("PRIVATE"));
});

// Core is an independent coverage claim; seeded-provenance receipts cannot pass it.
test("core hook requires exact core coverage and manifest receipt within twenty minutes", async () => {
  const source = readFileSync(join(__dirname, "index.cjs"), "utf8");
  const coreEnv = { ...env, S17_ACCEPTANCE_PARTITION: "core", S17_CORE_MEDIA_CONFIRM: "store/key/hash" };
  const core = { ...receipt, partition: "core", fixture: "fresh-prerequisites-real-proposal-closure",
    media: { store: "store", key: "key", sha256: "hash", cleanup: "operator-owned" } };
  for (const [value, expected] of [[core, "cancel"], [{ ...core, elapsedMs: 1_050_000 }, "cancel"], [receipt, "fail"],
    [{ ...core, fixture: receipt.fixture }, "fail"], [{ ...core, elapsedMs: 1_200_000 }, "fail"],
    [{ ...core, media: { ...core.media, key: "foreign" } }, "fail"], [{ ...core, media: undefined }, "fail"]]) {
    const calls = [];
    const context = { module: { exports: {} }, console: { log: () => {} },
      process: { execPath: process.execPath, cwd: () => __dirname, env: coreEnv },
      require: name => {
        if (name === "node:child_process") return { spawnSync: () => ({ status: 0 }) };
        if (name === "./production-environment.cjs") return { assertProductionEnvironment: () => {} };
        if (name === "./safe-progress.cjs") return { runWithSafeProgress: async (_c, _a, options) => {
          assert.equal(options.timeout, 1_200_000);
          return { status: 0, stdout: JSON.stringify(value), stderr: "" };
        } };
        return require(name);
      } };
    vm.runInNewContext(source, context);
    await context.module.exports.onPreBuild({ utils: { build: {
      failBuild: () => calls.push("fail"), cancelBuild: () => calls.push("cancel"),
    } } });
    assert.deepEqual(calls, [expected]);
  }
});
