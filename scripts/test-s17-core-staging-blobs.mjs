import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { blobOperation, confirmCandidate, confirmSite } from "./s17-core-staging-blobs.mjs";

const candidate = "a".repeat(40);
const branch = "codex/s22-evaluator-local";
const repo = "antoniobravocabanillas/icc-topografia";
const site = { id: "6b8c43fb-6083-450a-9b85-46a820fb6358", name: "terraqo-platform-staging",
  ssl_url: "https://terraqo-platform-staging.netlify.app", build_settings: { repo_path: repo, repo_branch: branch } };
confirmSite(site);
for (const change of [{ id: randomUUID() }, { name: "production" }, { ssl_url: "https://example.invalid" },
  { build_settings: { repo_path: "foreign", repo_branch: branch } }, { build_settings: { repo_path: repo, repo_branch: "main" } }])
  assert.throws(() => confirmSite({ ...site, ...change }));
const git = { branch, status: "", "rev-parse": candidate, remote: `https://github.com/${repo}.git`,
  "ls-remote": `${candidate}\trefs/heads/${branch}` };
const fakeGit = values => ([command]) => values[command];
assert.equal(confirmCandidate(candidate, fakeGit(git)), candidate);
for (const change of [{ branch: "main" }, { status: "?? new-file" }, { remote: "foreign" },
  { "rev-parse": "b".repeat(40) }, { "ls-remote": "" }])
  assert.throws(() => confirmCandidate(candidate, fakeGit({ ...git, ...change })));
for (const invalid of [undefined, "a", "A".repeat(40)]) assert.throws(() => confirmCandidate(invalid, fakeGit(git)));

const bytes = await readFile(new URL("./fixtures/public-archive/media/nivelacion.webp", import.meta.url));
const sandbox = await mkdtemp(path.join(os.tmpdir(), "s17-core-blobs-test-"));
const dir = path.join(sandbox, "s17-core-staging-blobs");
const file = path.join(dir, "active.json");
const proofFile = path.join(sandbox, "s17-core-db-cleanup-verified.json");
const active = async () => JSON.parse(await readFile(file, "utf8"));
const objects = new Map();
let beforePut, afterPut, beforeRead, onDelete, puts = 0, deletes = 0;
const store = {
  async set(key, data, options) {
    puts++;
    assert.equal(options.onlyIfNew, true);
    const manifest = await active();
    assert.equal(manifest.state, "preparing", "Ownership persisted before provider write");
    assert.equal(key, `worklog-evidence/s17-core/${manifest.runId}/reference.webp`);
    assert.equal(manifest.assets.length, 1);
    assert.equal(manifest.assets[0].sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.equal(manifest.assets[0].size, bytes.length);
    assert.deepEqual(Buffer.from(data), bytes);
    await beforePut?.(key);
    if (objects.has(key)) return { modified: false };
    objects.set(key, { data, metadata: { ...options.metadata } });
    await afterPut?.(key);
    return { modified: true };
  },
  async getWithMetadata(key, options) {
    assert.deepEqual(options, { type: "arrayBuffer", consistency: "strong" });
    await beforeRead?.(key);
    return objects.get(key) ?? null;
  },
  async delete(key) {
    deletes++;
    assert.equal((await active()).state, "cleaning", "Cleaning state persisted before delete");
    if (onDelete) return onDelete(key);
    objects.delete(key);
  },
};
const operate = (command, run) => blobOperation(command, { dir, store, candidate, expectedRun: run });
const proof = manifest => writeFile(proofFile, JSON.stringify({ run: manifest.runId, candidate: manifest.candidate, passed: true, remainingRows: 0 }));
const status = async run => (await operate("inspect", run)).readback[0].status;
const clean = async run => { await proof(await active()); return operate("cleanup", run); };
try {
  for (const run of [undefined, "../escape", "0".repeat(36), randomUUID().toUpperCase()])
    await assert.rejects(operate("prepare", run), /UUIDv4/);
  const run = randomUUID();
  const prepared = await operate("prepare", run);
  assert.equal(prepared.state, "prepared");
  assert.equal(prepared.runId, run);
  assert.equal(prepared.siteId, site.id);
  assert.equal(prepared.store, "terraqo-worklog-evidence");
  const key = prepared.assets[0].key;
  const own = structuredClone(objects.get(key));
  const original = await readFile(file, "utf8");
  assert.equal(await status(run), "verified");
  assert.equal(await readFile(file, "utf8"), original, "Inspect does not mutate ownership");
  await assert.rejects(operate("prepare", randomUUID()), /active run/);
  await assert.rejects(operate("cleanup", randomUUID()), /matching active/);
  await assert.rejects(operate("cleanup", run), /artifact required/);
  for (const bad of [{ run: randomUUID() }, { candidate: "b".repeat(40) }, { passed: false },
    { remainingRows: 1 }, { remainingRows: "0" }, { extra: true }]) {
    await writeFile(proofFile, JSON.stringify({ run, candidate, passed: true, remainingRows: 0, ...bad }));
    await assert.rejects(operate("cleanup", run), /artifact mismatch/);
  }
  assert.equal(deletes, 0);
  assert.equal(await readFile(file, "utf8"), original);
  await writeFile(file, JSON.stringify({ ...prepared, assets: [{ ...prepared.assets[0], key: "foreign" }] }));
  await assert.rejects(operate("cleanup", run), /prefix or content/);
  await writeFile(file, original);
  await proof(prepared);
  for (const row of [{ ...own, metadata: {} }, { ...own, metadata: { ...own.metadata, extra: "drift" } },
    { ...own, data: Uint8Array.of(1).buffer }]) {
    objects.set(key, row);
    await assert.rejects(operate("cleanup", run), /Ownership or byte mismatch/);
    assert.equal((await active()).state, "cleaning");
    assert.equal(deletes, 0);
  }
  assert.equal(await status(run), "changed");
  objects.set(key, own);
  onDelete = () => { throw Error("secret signed URL must not escape"); };
  await assert.rejects(operate("cleanup", run), /Cleanup incomplete/);
  assert.equal((await active()).state, "cleaning");
  onDelete = key => { objects.delete(key); throw Error("lost delete ack"); };
  assert.equal((await operate("cleanup", run)).state, "cleaned");
  assert.equal((await operate("cleanup", run)).state, "cleaned");
  await rm(proofFile);
  await assert.rejects(operate("cleanup", run), /artifact required/);
  await assert.rejects(operate("prepare", run), /cannot be reused/);
  objects.set(key, own);
  await assert.rejects(operate("prepare", randomUUID()), /Previous run key/);
  await proof(prepared);
  await assert.rejects(operate("cleanup", run), /Cleaned key/);
  objects.delete(key);
  onDelete = undefined;

  // Collision before a write and a concurrent onlyIfNew collision never grant ownership.
  for (const race of [false, true]) {
    const nextRun = randomUUID(), foreignKey = `worklog-evidence/s17-core/${nextRun}/reference.webp`;
    const foreign = { data: Uint8Array.from(bytes).buffer, metadata: {} };
    const count = puts;
    if (race) beforePut = key => objects.set(key, foreign);
    else objects.set(foreignKey, foreign);
    await assert.rejects(operate("prepare", nextRun), /already exists|collision/);
    assert.equal(puts, count + Number(race));
    assert.equal((await active()).state, "preparing");
    assert.equal(await status(nextRun), "foreign");
    const deleteCount = deletes;
    await assert.rejects(clean(nextRun), /Ownership or byte mismatch/);
    assert.equal(deletes, deleteCount);
    assert.equal(objects.get(foreignKey), foreign);
    // Fake foreign owner removes its own object; the operator only verifies absence.
    objects.delete(foreignKey);
    beforePut = undefined;
    assert.equal((await clean(nextRun)).state, "cleaned");
    assert.equal(deletes, deleteCount);
  }

  afterPut = () => { throw Error("lost successful write ack"); };
  const lostRun = randomUUID();
  const lost = await operate("prepare", lostRun);
  assert.equal(lost.state, "prepared");
  assert.notEqual(lost.ownerId, prepared.ownerId);
  // Recover durable preparing state after process interruption.
  await writeFile(file, JSON.stringify({ ...lost, state: "preparing" }));
  await clean(lostRun);
  afterPut = undefined;
  beforePut = () => { throw Error("secret provider failure"); };
  const absentRun = randomUUID();
  await assert.rejects(operate("prepare", absentRun), /Prepare readback failed/);
  assert.equal((await active()).state, "preparing");
  assert.equal(await status(absentRun), "absent");
  await clean(absentRun);
  beforePut = undefined;

  // Provider exceptions are sanitized, with the recoverable manifest retained.
  afterPut = () => { beforeRead = () => { throw Error("secret credential"); }; };
  const failedRun = randomUUID();
  await assert.rejects(operate("prepare", failedRun), error => error.message === "Operator command failed; inspect active.json before retrying");
  beforeRead = undefined;
  afterPut = undefined;
  assert.equal((await active()).state, "preparing");
  await clean(failedRun);

  // Hold one operator inside provider readback to exercise the exclusive OS lock.
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  beforeRead = async () => { entered(); await gate; };
  const pending = operate("inspect", failedRun);
  await waiting;
  try { await assert.rejects(operate("cleanup", failedRun), /local S17 core operator lock/); }
  finally { release(); }
  await pending;
  beforeRead = undefined;
  assert.equal(objects.size, 0);
  console.log("PASS S17 core blobs: exact fixture, staging/commit guards, durable states, exclusive lock, collision/drift denial, lost acknowledgments, required DB proof and absence recovery (offline fakeStore only).");
} finally {
  // Only exact files in this test-created temporary directory are removed.
  assert.equal(path.dirname(sandbox), os.tmpdir());
  await rm(file, { force: true });
  await rm(proofFile, { force: true });
  await rmdir(dir);
  await rmdir(sandbox);
}
