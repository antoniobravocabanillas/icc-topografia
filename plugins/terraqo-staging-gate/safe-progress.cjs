/* eslint-disable @typescript-eslint/no-require-imports -- Netlify loads this helper through its CommonJS plugin. */
const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");

const GATES = new Set(["s06", "s07", "s08", "s09", "s10", "s11", "s12", "s13", "s14", "s15", "s16-s17-draft", "s16-s17-controls-draft", "s17-provenance", "s18-preflight", "s18-hosted", "s20-owned-recovery"]);
const DISCLOSURE = new Set(["revoke-ui", "idempotency-membership", "invitation-ui", "authorized-public-read", "visitor-navigation", "responsive-capture", "isolation-and-database-guards", "creation-replay", "concurrent-approval-replay", "live-approval-membership", "approval-revocation-race", "invitation-expiry"]);
const DIAGNOSTIC_BYTES = 128 * 1024;
const LINE_CHARS = 16 * 1024;
const PROGRESS_BYTES = 64 * 1024;

function safeProgress(line) {
  const milestone = /^S17_DISCLOSURE_STEP ([a-z-]+)$/.exec(line);
  if (milestone && DISCLOSURE.has(milestone[1])) return line;
  let entry;
  try { entry = JSON.parse(line); } catch { return null; }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const safe = {};
  if (entry.gate === "s20-partial-upload" && /^[a-f0-9-]{36}$/.test(entry.run || "")) {
    safe.gate = entry.gate; safe.run = entry.run;
    if (entry.failure && ["journey", "drain", "close", "cleanup", "disconnect", "receipt"].includes(entry.failure.stage)) {
      safe.failedPhase = entry.failure.stage;
      if (["preflight", "fixture", "login", "partial-upload", "reload-pending", "retry", "durability", "replay", "reload-complete", "close", "cleanup", "disconnect", "receipt"].includes(entry.failure.phase)) safe.phase = entry.failure.phase;
      if (["assertion", "timeout", "error", "unknown"].includes(entry.failure.kind)) safe.code = entry.failure.kind;
      const site = entry.failure.site;
      if (["test-s20-partial-upload-browser.ts", "test-s20-write-barrier.ts", "s20-write-barrier.ts"].includes(site?.file) && Number.isSafeInteger(site.line) && Number.isSafeInteger(site.column)) safe.location = `${site.file}:${site.line}:${site.column}`;
      if (typeof entry.barrier?.uncertain === "boolean") safe.uncertain = entry.barrier.uncertain;
      const categories = ["api-login", "api-replay", "api-auth", "api-create", "api-evidence", "api-other", "rsc-unknown", "page-other", "unspecified"];
      if (entry.barrier?.pending) safe.pendingCategories = Object.keys(entry.barrier.pending).filter(key => categories.includes(key));
      if (Array.isArray(entry.barrier?.events)) safe.writeEvents = entry.barrier.events.slice(-20).filter(event => categories.includes(event.category) && ["begin", "response-success", "response-other", "finished", "failed"].includes(event.event))
        .map(event => ({ category: event.category, event: event.event }));
    }
    if (["intent", "owned-storage"].includes(entry.phase)) safe.phase = entry.phase;
    if (entry.phase === "owned-storage") {
      for (const key of ["graphDigest", "draftKey"]) if (/^[a-f0-9]{64}$/.test(entry[key] || "")) safe[key] = entry[key];
      if (Array.isArray(entry.media) && entry.media.length <= 2) {
        safe.media = entry.media.map(item => {
          const value = {};
          for (const key of ["id", "worklogId"]) if (/^[A-Za-z0-9_-]{1,100}$/.test(item?.[key] || "")) value[key] = item[key];
          for (const key of ["sourceSha256", "storedSha256"]) if (/^[a-f0-9]{64}$/.test(item?.[key] || "")) value[key] = item[key];
          if (/^worklog-evidence\/[A-Za-z0-9_-]{1,100}\/[A-Za-z0-9_.-]{1,150}$/.test(item?.storageKey || "")) value.storageKey = item.storageKey;
          if (Number.isSafeInteger(item?.size) && item.size > 0 && item.size <= 20_000_000) value.size = item.size;
          return value;
        });
      }
    }
  }
  if (GATES.has(entry.gate) || entry.gate === "s17-partition") {
    safe.gate = entry.gate;
    if (entry.gate === "s17-partition") {
      if (["disclosure", "cancellation", "core"].includes(entry.partition)) safe.partition = entry.partition;
      if (/^[a-f0-9-]{36}$/.test(entry.run || "")) safe.run = entry.run;
      for (const key of ["servedCommit", "buildCommit"]) if (/^[a-f0-9]{40}$/.test(entry[key] || "")) safe[key] = entry[key];
      for (const key of ["servedDeployId", "buildDeployId"]) if (/^[a-f0-9]{24}$/.test(entry[key] || "")) safe[key] = entry[key];
      if (["staging", "local"].includes(entry.target)) safe.target = entry.target;
      if (["fresh-seeded-accepted-provenance", "fresh-prerequisites-real-proposal-closure"].includes(entry.fixture)) safe.fixture = entry.fixture;
      if (entry.fullFlowEquivalent === false) safe.fullFlowEquivalent = false;
      if (entry.cleanup === "independent-readback") safe.cleanup = entry.cleanup;
      if (Number.isSafeInteger(entry.elapsedMs) && entry.elapsedMs >= 0) safe.elapsedMs = entry.elapsedMs;
    }
    for (const key of ["phase", "failedPhase", "journeyPhase"]) {
      if (typeof entry[key] === "string" && /^[a-z0-9-]{1,60}$/.test(entry[key])) safe[key] = entry[key];
    }
    for (const key of ["actual", "expected"]) if (Number.isSafeInteger(entry[key])) safe[key] = entry[key];
    for (const key of ["passed", "preflightPassed", "acceptancePassed", "fixturesWritten"]) {
      if (typeof entry[key] === "boolean") safe[key] = entry[key];
    }
    if (entry.gate === "s20-owned-recovery" && ["rehearse", "clean"].includes(entry.mode)) safe.mode = entry.mode;
    if (entry.gate === "s16-s17-controls-draft") {
      if (typeof entry.controlsPassed === "boolean") safe.controlsPassed = entry.controlsPassed;
      if (["staging", "local"].includes(entry.target)) safe.target = entry.target;
      if (typeof entry.commit === "string" && /^[a-f0-9]{40}$/.test(entry.commit)) safe.commit = entry.commit;
      if (typeof entry.deployId === "string" && /^[a-f0-9]{24}$/.test(entry.deployId)) safe.deployId = entry.deployId;
    }
    if (entry.gate === "s17-provenance") {
      // These are fixed protocol labels, never fixture/customer values.
      for (const [key, value] of Object.entries({ uiIntent: "expectedAcceptedProposalId", historicalScope: "database-dto-ui-verified", certificate: "bound-scope-private" })) {
        if (entry[key] === value) safe[key] = value;
      }
      if (Number.isSafeInteger(entry.boundRevisions) && entry.boundRevisions >= 0) safe.boundRevisions = entry.boundRevisions;
    }
    if (entry.gate === "s16-s17-draft" && ["verified", "failed"].includes(entry.cleanup)) {
      safe.cleanup = entry.cleanup;
      if (typeof entry.run === "string" && /^[a-f0-9-]{36}$/.test(entry.run)) safe.run = entry.run;
    }
  }
  for (const key of ["s22Step", "attentionStep", "authenticatedAttentionFailedAt", "attentionCleanup", "errorType", "code"]) {
    if (typeof entry[key] === "string" && /^[A-Za-z0-9_-]{1,60}$/.test(entry[key])) safe[key] = entry[key];
  }
  return Object.keys(safe).length ? JSON.stringify(safe) : null;
}

function runWithSafeProgress(command, args, options, { emit = (line) => console.log(line), killAfterMs = 1000 } = {}) {
  return new Promise((resolve) => {
    let timedOut = false;
    let spawnError;
    let progressBytes = 0;
    let escalation;
    const streams = [];
    const { timeout, ...spawnOptions } = options;
    delete spawnOptions.encoding;
    // Ignore stdin and never inherit output: all emitted content passes projection.
    const child = spawn(command, args, { ...spawnOptions, stdio: ["ignore", "pipe", "pipe"] });
    function capture(stream) {
      const state = { tail: Buffer.alloc(0), pending: "", dropping: false, decoder: new StringDecoder("utf8") };
      streams.push(state);
      function consume(text) {
        for (const part of text.split(/(?<=\n)/)) {
          const complete = part.endsWith("\n");
          if (!state.dropping) {
            if (state.pending.length + part.length > LINE_CHARS) {
              state.pending = "";
              state.dropping = true;
            } else state.pending += part;
          }
          if (complete) {
            if (!state.dropping) publish(state.pending.replace(/\r?\n$/, ""));
            state.pending = "";
            state.dropping = false;
          }
        }
      }
      stream.on("data", (chunk) => {
        // Copy the bounded tail so a large incoming chunk cannot stay referenced.
        state.tail = Buffer.from(Buffer.concat([state.tail, chunk.subarray(-DIAGNOSTIC_BYTES)]).subarray(-DIAGNOSTIC_BYTES));
        consume(state.decoder.write(chunk));
      });
      stream.on("end", () => {
        consume(state.decoder.end());
        if (!state.dropping && state.pending) publish(state.pending);
        state.pending = "";
      });
      return state;
    }
    function publish(line) {
      const safe = safeProgress(line);
      if (!safe) return;
      const bytes = Buffer.byteLength(safe) + 1;
      if (progressBytes + bytes > PROGRESS_BYTES) return;
      progressBytes += bytes;
      emit(safe);
    }
    const stdout = capture(child.stdout);
    const stderr = capture(child.stderr);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      escalation = setTimeout(() => {
        child.kill("SIGKILL");
        // Descendants may retain inherited pipes; do not wait forever for EOF.
        child.stdout.destroy();
        child.stderr.destroy();
      }, killAfterMs);
    }, timeout);
    child.on("error", (error) => { spawnError = error; });
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      clearTimeout(escalation);
      for (const state of streams) state.pending = "";
      resolve({ status: timedOut || spawnError ? null : status, signal, error: spawnError,
        stdout: stdout.tail.toString("utf8"), stderr: stderr.tail.toString("utf8") });
    });
  });
}

module.exports = { runWithSafeProgress };
