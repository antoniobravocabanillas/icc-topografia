import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import { getDeployStore } from "@netlify/blobs";

export const S20_SITE_ID = "6b8c43fb-6083-450a-9b85-46a820fb6358";
export const S20_BRANCH = "codex/s22-evaluator-local";
export const S20_STORE = "s20-acceptance";
export const S20_FILE_LIMIT = 10 * 1024 * 1024;
export const S20_TOTAL_LIMIT = 30 * 1024 * 1024;
export const S20_NAMES = Object.freeze([
  "s20-rejected-upload-375.png",
  ...[1440, 375, 320].map(width => `disclosure-professional-${width}.png`),
  ...["company", "professional"].flatMap(actor => [1440, 375, 320].map(width => `private-certificate-${actor}-${width}.png`)),
].sort());
export type S20Identity = { run: string; deployId: string; commit: string };
type Entry = { name: string; size: number; sha256: string };
export type S20Manifest = S20Identity & {
  siteId: string; branch: string; diagnosticOnly: true; acceptancePassed: false;
  files: Entry[]; missingNames: string[];
};
export const s20Hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function validateS20Identity(identity: S20Identity) {
  assert.match(identity.run, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.match(identity.deployId, /^[a-f0-9]{24}$/);
  assert.match(identity.commit, /^[a-f0-9]{40}$/);
}
export function validateS20Entries(files: Entry[]) {
  assert.ok(Array.isArray(files) && files.length >= 1 && files.length <= 10, "Expected 1..10 screenshots");
  const names = new Set<string>();
  let total = 0;
  for (const file of files) {
    assert.ok(file && S20_NAMES.includes(file.name), "Screenshot name outside allowlist");
    assert.ok(!names.has(file.name), "Duplicate screenshot"); names.add(file.name);
    assert.ok(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= S20_FILE_LIMIT, "Invalid screenshot size");
    total += file.size; assert.ok(total <= S20_TOTAL_LIMIT, "Screenshot total exceeds 30MB");
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
  }
  return S20_NAMES.filter(name => !names.has(name));
}
export function validateS20Manifest(value: unknown, identity: S20Identity): S20Manifest {
  validateS20Identity(identity);
  assert.ok(value && typeof value === "object", "Missing manifest: export is incomplete");
  const manifest = value as S20Manifest;
  for (const key of ["run", "deployId", "commit"] as const) assert.equal(manifest[key], identity[key]);
  assert.equal(manifest.siteId, S20_SITE_ID); assert.equal(manifest.branch, S20_BRANCH);
  assert.equal(manifest.diagnosticOnly, true); assert.equal(manifest.acceptancePassed, false);
  assert.deepEqual(manifest.missingNames, validateS20Entries(manifest.files));
  return manifest;
}
export function verifyS20Bytes(file: Entry, bytes: Uint8Array) {
  assert.equal(bytes.byteLength, file.size, "Screenshot size mismatch");
  assert.equal(s20Hash(bytes), file.sha256, "Screenshot hash mismatch");
}

export function prepareS20Export(identity: S20Identity, files: Entry[]) {
  validateS20Identity(identity);
  const missingNames = files.length ? validateS20Entries(files) : [...S20_NAMES];
  const receipt = { gate: "s20-hosted", phase: files.length ? "evidence-exported" : "evidence-export-skipped",
    ...identity, diagnosticOnly: true, acceptancePassed: false, exported: files.length > 0,
    files: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0), missingNames };
  const manifest: S20Manifest | null = files.length ? { ...identity, siteId: S20_SITE_ID, branch: S20_BRANCH,
    diagnosticOnly: true, acceptancePassed: false, missingNames,
    files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 })) } : null;
  return { receipt, manifest };
}

/** Reject links in every existing component, including a linked source/output parent. */
export async function assertS20PlainPath(target: string) {
  assert.ok(!target.split(/[\\/]/).includes(".."), "Traversal is forbidden");
  const absolute = path.resolve(target);
  let current = path.parse(absolute).root;
  for (const segment of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = await lstat(current);
    assert.ok(!stat.isSymbolicLink(), "Symlinks are forbidden");
  }
  return absolute;
}

export async function collectS20Artifacts(directory: string) {
  const files: Array<Entry & { bytes: Buffer }> = [];
  let source: string;
  try { source = await assertS20PlainPath(directory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return files;
    throw error;
  }
  assert.ok((await lstat(source)).isDirectory());
  // The runner also writes unrelated evidence here. Never upload it or arbitrary JSON.
  for (const name of (await readdir(source)).sort()) {
    const target = path.join(source, name);
    const before = await lstat(target);
    assert.ok(!before.isSymbolicLink(), "Symlinks are forbidden");
    if (!S20_NAMES.includes(name)) continue;
    assert.ok(before.isFile() && before.size > 0 && before.size <= S20_FILE_LIMIT, "Invalid screenshot file");
    assert.ok(files.reduce((sum, file) => sum + file.size, 0) + before.size <= S20_TOTAL_LIMIT);
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const stat = await handle.stat();
      assert.ok(stat.isFile() && stat.ino === before.ino && stat.dev === before.dev && stat.size === before.size);
      // Read at most the declared size plus one, so a growing file cannot exhaust memory.
      const buffer = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const result = await handle.read(buffer, length, buffer.length - length, null);
        if (!result.bytesRead) break;
        length += result.bytesRead;
      }
      assert.equal(length, stat.size, "Screenshot changed during read");
      await assertS20PlainPath(target);
      const after = await lstat(target);
      assert.ok(after.ino === stat.ino && after.dev === stat.dev && after.size === stat.size && after.mtimeMs === stat.mtimeMs);
      const bytes = buffer.subarray(0, length);
      files.push({ name, size: length, sha256: s20Hash(bytes), bytes });
    } finally { await handle.close(); }
  }
  if (files.length) validateS20Entries(files);
  return files;
}

/** Diagnostic synthetic screenshots only; this function never establishes acceptance. */
export async function exportS20Artifacts(directory: string, run: string, deployId: string, commit: string) {
  const identity = { run, deployId, commit }; validateS20Identity(identity);
  assert.equal(process.env.SITE_ID, S20_SITE_ID);
  assert.equal(process.env.COMMIT_REF, commit); assert.equal(process.env.BRANCH, S20_BRANCH);
  const context = JSON.parse(Buffer.from(process.env.NETLIFY_BLOBS_CONTEXT || "", "base64").toString("utf8"));
  assert.equal(context.siteID, S20_SITE_ID); assert.equal(context.deployID, deployId);
  const files = await collectS20Artifacts(directory);
  const { receipt, manifest } = prepareS20Export(identity, files);
  if (!manifest) { console.log(JSON.stringify(receipt)); return receipt; }
  // Deploy stores are private, authenticated Blobs stores, never public assets/document storage.
  const store = getDeployStore({ name: S20_STORE, deployID: deployId,
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30000), redirect: "error" }) });
  for (const file of files) await store.set(`${run}/${file.name}`, new Uint8Array(file.bytes).buffer, { metadata: { sha256: file.sha256 } });
  // Manifest is the final write. A partial/missing manifest is never evidence of acceptance.
  await store.setJSON(`${run}/manifest.json`, manifest);
  console.log(JSON.stringify(receipt));
  return receipt;
}
