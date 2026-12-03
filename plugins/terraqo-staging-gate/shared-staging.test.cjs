/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the Netlify CommonJS entrypoint. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const { runWithSafeProgress } = require("./safe-progress.cjs");

test("safe-progress retains pending-migration status for the hook without printing raw child output", async () => {
  const emitted = [];
  const result = await runWithSafeProgress(process.execPath, ["-e", "console.error('Shared staging read-only FAIL: MIGRATION_PENDING. SECRET'); process.exitCode = 1;"],
    { timeout: 5000, shell: false }, { emit: line => emitted.push(line) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Shared staging read-only FAIL: MIGRATION_PENDING\./);
  assert.ok(emitted.every(line => !line.includes("SECRET")));
});

test("shared staging always uses readonly checker in both hooks, independent of stale phase/diagnostics", async () => {
  for (const phase of [undefined, "workspace-administration", "s24", "customer-attention", "invalid"]) {
    for (const status of [0, 1, null, "pending"]) {
      const calls = [];
      const context = {
        module: { exports: {} }, console: { log: () => {} },
        process: { execPath: "node", cwd: () => "/repo", env: { SITE_ID: "6b8c43fb-6083-450a-9b85-46a820fb6358", PLATFORM_STAGING_CLOUD_PHASE: phase, S24_STAGING_DIAGNOSTIC_TARGET: "stale", S20_OWNED_RECOVERY: "stale" } },
        require: name => {
          if (name === "node:child_process") return { spawnSync: () => { throw new Error("No fixture preparation allowed"); } };
          if (name === "./production-environment.cjs") return { assertProductionEnvironment: () => {} };
          if (name === "./safe-progress.cjs") return { runWithSafeProgress: async (_file, args, options) => {
            assert.match(args[2], /verify-shared-staging-readonly\.ts$/);
            assert.equal(options.shell, false); assert.equal(options.timeout, 120000);
            calls.push(args[3]); return { status: status === "pending" ? 1 : status, stdout: "SECRET", stderr: status === "pending" ? "Shared staging read-only FAIL: MIGRATION_PENDING. SECRET" : "SECRET" };
          } };
          return require(name);
        },
      };
      vm.runInNewContext(readFileSync(join(__dirname, "index.cjs"), "utf8"), context);
      let failures = 0, shown = 0;
      const utils = { build: { failBuild: text => {
        assert.ok(!text.includes("SECRET"));
        if (status === "pending") assert.match(text, /MIGRATION_PENDING/);
        failures++;
      }, cancelBuild: () => { throw new Error("Readonly checks must allow build"); } }, status: { show: () => { shown++; } } };
      await context.module.exports.onPreBuild({ utils });
      await context.module.exports.onSuccess({ utils });
      assert.deepEqual(calls, ["prepare", "verify"]);
      assert.equal(failures, status === 0 ? 0 : 2);
      assert.equal(shown, status === 0 ? 1 : 0);
    }
  }
});
