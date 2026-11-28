/* eslint-disable @typescript-eslint/no-require-imports -- Exercises the CommonJS Netlify plugin and its module loader. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const { runWithSafeProgress } = require("./safe-progress.cjs");

function run(source, extra = {}) {
  const lines = [];
  const promise = runWithSafeProgress(process.execPath, ["-e", source], {
    timeout: 5000, shell: false, ...extra,
  }, { emit: (line) => lines.push(line), killAfterMs: 50 });
  return { lines, promise };
}

test("split chunks, CRLF, stderr projection and final unterminated milestone stream before exit", async () => {
  const execution = run(`
    process.stdout.write('{"gate":"s16-s17-draft","pha');
    setTimeout(() => {
      process.stdout.write('se":"ready","customer":"PRIVATE"}\\r\\n');
      process.stderr.write('{"gate":"s16-s17-draft","cleanup":"verified","error":"PRIVATE"}\\n');
      process.stdout.write('S17_DISCLOSURE_');
      setTimeout(() => {
        process.stdout.write('STEP visitor-navigation\\n');
        process.stdin.resume();
      }, 20);
    }, 20);
    setTimeout(() => process.stdout.write('S17_DISCLOSURE_STEP responsive-capture'), 250);
    setTimeout(() => process.exit(0), 600);
  `);
  // This assertion runs while the real child remains alive.
  const deadline = Date.now() + 4000;
  while (!execution.lines.includes("S17_DISCLOSURE_STEP visitor-navigation") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(execution.lines.includes("S17_DISCLOSURE_STEP visitor-navigation"));
  assert.ok(!execution.lines.includes("S17_DISCLOSURE_STEP responsive-capture"));
  const result = await execution.promise;
  assert.equal(result.status, 0);
  assert.ok(execution.lines.includes('{"gate":"s16-s17-draft","phase":"ready"}'));
  assert.ok(execution.lines.includes('{"gate":"s16-s17-draft","cleanup":"verified"}'));
  assert.ok(execution.lines.includes("S17_DISCLOSURE_STEP responsive-capture"));
  assert.ok(!execution.lines.join("").includes("PRIVATE"));
});

test("nonzero exit retains bounded diagnostics without emitting raw output or unsafe fields", async () => {
  const { lines, promise } = run(`
    process.stdout.write('SECRET_CUSTOMER '.repeat(30000) + 'S17_DISCLOSURE_STEP revoke-ui\\n');
    process.stderr.write('SECRET_ENV '.repeat(30000) + '\\n');
    process.stdout.write('S17_DISCLOSURE_STEP unknown-secret\\n');
    process.stdout.write('{"gate":"unknown","phase":"ready","secret":"PRIVATE"}\\n');
    process.stdout.write('{"gate":"s16-s17-draft","phase":"https://secret","expected":2,"actual":1,"env":{"KEY":"PRIVATE"}}\\n');
    process.stderr.write('ERR_ASSERTION verify-s16-collaboration.ts:42:7\\n');
    process.stdout.write('{"attentionStep":"cleanup","errorType":"Error","code":"ERR_ASSERTION","message":"PRIVATE"}\\n');
    process.exitCode = 7;
  `);
  const result = await promise;
  assert.equal(result.status, 7);
  assert.ok(Buffer.byteLength(result.stdout) <= 128 * 1024);
  assert.ok(Buffer.byteLength(result.stderr) <= 128 * 1024);
  assert.match(result.stderr, /ERR_ASSERTION verify-s16-collaboration.ts:42:7/);
  assert.deepEqual(lines, [
    '{"gate":"s16-s17-draft","actual":1,"expected":2}',
    '{"attentionStep":"cleanup","errorType":"Error","code":"ERR_ASSERTION"}',
  ]);
});

test("exact recovery receipts and phase-free controls finals survive streaming projection", async () => {
  const receipts = [
    { gate: "s20-owned-recovery", mode: "rehearse", passed: true, phase: "intact" },
    { gate: "s20-owned-recovery", mode: "clean", passed: true, phase: "known-rows-absent" },
    { gate: "s20-owned-recovery", mode: "clean", passed: false, phase: "unknown", code: "RECOVERY_FAILED" },
    { gate: "s16-s17-controls-draft", controlsPassed: true, target: "staging", commit: "a".repeat(40), deployId: "b".repeat(24) },
    { gate: "s16-s17-controls-draft", controlsPassed: false, target: "local" },
    { gate: "s17-provenance", uiIntent: "expectedAcceptedProposalId", boundRevisions: 2, historicalScope: "database-dto-ui-verified", certificate: "bound-scope-private" },
    { gate: "s18-hosted", passed: true },
  ];
  const inputs = receipts.map((receipt) => ({ ...receipt, artifactDir: "/private/customer", payload: { secret: "PRIVATE" }, message: "PRIVATE", env: "PRIVATE" }));
  const { lines, promise } = run(`for (const receipt of ${JSON.stringify(inputs)}) console.log(JSON.stringify(receipt));`);
  assert.equal((await promise).status, 0);
  assert.deepEqual(lines.map((line) => JSON.parse(line)), receipts);
});

test("receipt metadata rejects private strings and invalid typed values", async () => {
  const inputs = [
    { gate: "s16-s17-controls-draft", controlsPassed: "true", target: "PRIVATE", commit: "PRIVATE", deployId: "PRIVATE", artifactDir: "PRIVATE" },
    { gate: "s20-owned-recovery", mode: "PRIVATE", passed: "true" },
    { gate: "s17-provenance", uiIntent: "PRIVATE", historicalScope: "PRIVATE", certificate: "PRIVATE", boundRevisions: -1 },
  ];
  const { lines, promise } = run(`for (const receipt of ${JSON.stringify(inputs)}) console.log(JSON.stringify(receipt));`);
  assert.equal((await promise).status, 0);
  assert.deepEqual(lines.map((line) => JSON.parse(line)), inputs.map(({ gate }) => ({ gate })));
});

test("timeout stays failure even if SIGTERM handler exits successfully", async () => {
  const { promise } = run(`
    process.on('SIGTERM', () => process.exit(0));
    setInterval(() => {}, 1000);
  `, { timeout: 350 });
  assert.equal((await promise).status, null);
});

test("timeout forcibly terminates a child ignoring SIGTERM", async () => {
  const start = Date.now();
  const { promise } = run(`process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`, { timeout: 350 });
  assert.equal((await promise).status, null);
  assert.ok(Date.now() - start < 4000);
});

test("spawn failure resolves as failure without leaking the error", async () => {
  const lines = [];
  const result = await runWithSafeProgress(join(__dirname, "missing-test-executable"), [], { timeout: 1000 }, { emit: (line) => lines.push(line) });
  assert.equal(result.status, null);
  assert.equal(result.error.code, "ENOENT");
  assert.deepEqual(lines, []);
});

test("progress budget is bounded and permits every approved S17 milestone", async () => {
  const milestones = ["revoke-ui", "idempotency-membership", "invitation-ui", "authorized-public-read", "visitor-navigation", "responsive-capture", "isolation-and-database-guards", "creation-replay", "concurrent-approval-replay", "live-approval-membership", "approval-revocation-race", "invitation-expiry"];
  const { lines, promise } = run(`
    for (const step of ${JSON.stringify(milestones)}) console.log('S17_DISCLOSURE_STEP ' + step);
    for (let i = 0; i < 10000; i++) console.log('{"gate":"s06","phase":"ready"}');
  `);
  assert.equal((await promise).status, 0);
  assert.deepEqual(lines.slice(0, milestones.length), milestones.map((step) => "S17_DISCLOSURE_STEP " + step));
  assert.ok(lines.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0) <= 64 * 1024);
});

test("hooks return promises and preserve timeout, failure summary and successful status", async () => {
  const source = readFileSync(join(__dirname, "index.cjs"), "utf8");
  for (const status of [0, 7, null]) {
    const calls = [];
    const context = {
      module: { exports: {} }, console: { log: () => assert.fail("raw output emitted") },
      process: { execPath: process.execPath, cwd: () => __dirname, env: { SITE_ID: "6b8c43fb-6083-450a-9b85-46a820fb6358" } },
      require: (name) => name === "./safe-progress.cjs" ? {
        runWithSafeProgress: async (_command, _args, options) => {
          assert.equal(options.timeout, 1_100_000);
          assert.equal(options.shell, false);
          return { status, stdout: '{"gate":"s16-s17-draft","phase":"ready"}\n', stderr: "SECRET ERR_ASSERTION verify-s16-collaboration.ts:42:7" };
        },
      } : name === "./production-environment.cjs" ? { assertProductionEnvironment: () => {} } : require(name),
    };
    vm.runInNewContext(source, context);
    for (const [hook, failure] of [["onPreBuild", "failBuild"], ["onSuccess", "failPlugin"]]) {
      const result = context.module.exports[hook]({ utils: {
        build: { failBuild: (message) => calls.push(["failBuild", message]), failPlugin: (message) => calls.push(["failPlugin", message]) },
        status: { show: (value) => calls.push(["show", value]) },
      } });
      assert.equal(typeof result.then, "function");
      await result;
      if (status !== 0) {
        const call = calls.at(-1);
        assert.equal(call[0], failure);
        assert.match(call[1], /s16-s17-draft:ready/);
        assert.match(call[1], /ERR_ASSERTION/);
        assert.match(call[1], /verify-s16-collaboration.ts:42:7/);
        assert.ok(!call[1].includes("SECRET"));
      } else if (hook === "onSuccess") assert.equal(calls.at(-1)[0], "show");
    }
  }
});

test("successful workspace prepare preserves each recovery cancellation", async () => {
  const source = readFileSync(join(__dirname, "index.cjs"), "utf8");
  for (const [flag, prefix] of [["S20_OWNED_RECOVERY", "S20"], ["S20_STAGING_DIAGNOSTIC_TARGET", "S20"], ["S19_STAGING_DIAGNOSTIC_TARGET", "S19"], ["S24_STAGING_DIAGNOSTIC_TARGET", "S24"]]) {
    const calls = [];
    const context = {
      module: { exports: {} }, console: { log: () => {} },
      process: { execPath: process.execPath, cwd: () => __dirname, env: {
        SITE_ID: "6b8c43fb-6083-450a-9b85-46a820fb6358", PLATFORM_STAGING_CLOUD_PHASE: "workspace-administration", [flag]: "on",
      } },
      require: (name) => {
        if (name === "node:child_process") return { spawnSync: () => ({ status: 0 }) };
        if (name === "./production-environment.cjs") return { assertProductionEnvironment: () => {} };
        if (name === "./safe-progress.cjs") return { runWithSafeProgress: async () => ({ status: 0, stdout: "", stderr: "" }) };
        return require(name);
      },
    };
    vm.runInNewContext(source, context);
    await context.module.exports.onPreBuild({ utils: { build: {
      failBuild: () => assert.fail("unexpected failure"), cancelBuild: (message) => calls.push(message),
    } } });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].startsWith(prefix));
  }
});

test("only pinned non-publishing S20 prebuild has the bounded extended budget", async () => {
  const source = readFileSync(join(__dirname, "index.cjs"), "utf8");
  for (const target of [undefined, "off", "invalid", "a".repeat(40) + "/" + "b".repeat(24)]) {
    const timeouts = [];
    const context = {
      module: { exports: {} }, console: { log: () => {} },
      process: { execPath: process.execPath, cwd: () => __dirname, env: {
        SITE_ID: "6b8c43fb-6083-450a-9b85-46a820fb6358", PLATFORM_STAGING_CLOUD_PHASE: "workspace-administration",
        S20_STAGING_DIAGNOSTIC_TARGET: target,
      } },
      require: name => {
        if (name === "node:child_process") return { spawnSync: () => ({ status: 0 }) };
        if (name === "./production-environment.cjs") return { assertProductionEnvironment: () => {} };
        if (name === "./safe-progress.cjs") return { runWithSafeProgress: async (_c, _a, options) => {
          timeouts.push(options.timeout); return { status: 7, stdout: "", stderr: "" };
        } };
        return require(name);
      },
    };
    vm.runInNewContext(source, context);
    const failures = [];
    const args = { utils: { build: { failBuild: () => failures.push("build"), failPlugin: () => failures.push("plugin") } } };
    await context.module.exports.onPreBuild(args);
    await context.module.exports.onSuccess(args);
    assert.deepEqual(timeouts, [target?.startsWith("aaaa") ? 2_100_000 : 1_100_000, 1_100_000]);
    assert.deepEqual(failures, ["build", "plugin"]);
  }
});
