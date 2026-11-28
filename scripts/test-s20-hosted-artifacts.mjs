import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, lstat, symlink, truncate, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { tsImport } from 'tsx/esm/api';
import { readS20Artifacts, s20ReadOnlyFetch } from './read-s20-staging-artifacts.mjs';

const { S20_NAMES, S20_SITE_ID, S20_BRANCH, S20_FILE_LIMIT, S20_TOTAL_LIMIT,
  collectS20Artifacts, validateS20Identity, validateS20Entries, validateS20Manifest,
  prepareS20Export, verifyS20Bytes, s20Hash } = await tsImport('./lib/s20-hosted-artifacts.ts', import.meta.url);
const identity = { run: '12345678-1234-4234-8234-123456789abc', deployId: 'a'.repeat(24), commit: 'b'.repeat(40) };
const bytes = Buffer.from('synthetic screenshot fixture');
const entry = (name = S20_NAMES[0], size = bytes.length) => ({ name, size, sha256: s20Hash(bytes) });
const manifest = (files = [entry()]) => ({ ...identity, siteId: S20_SITE_ID, branch: S20_BRANCH,
  diagnosticOnly: true, acceptancePassed: false, files,
  missingNames: S20_NAMES.filter(name => !files.some(file => file.name === name)) });
async function temporary(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 's20-artifacts-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const absent = async target => assert.rejects(lstat(target), { code: 'ENOENT' });
function storeFor(value, content = bytes) {
  return { async get(key) { return key.endsWith('/manifest.json') ? value : content; } };
}

test('exact allowlist, UUID, site/deploy/commit/branch and diagnostic-only identity', () => {
  assert.equal(S20_NAMES.length, 10);
  assert.equal(new Set(S20_NAMES).size, 10);
  validateS20Identity(identity);
  for (const [key, value] of [['run', '../escape'], ['run', '12345678-1234-1234-8234-123456789abc'],
    ['deployId', 'x'.repeat(24)], ['commit', 'a'.repeat(39)]]) {
    assert.throws(() => validateS20Identity({ ...identity, [key]: value }));
  }
  assert.deepEqual(validateS20Manifest(manifest(), identity).missingNames, S20_NAMES.slice(1));
  for (const [key, value] of [['siteId', 'production'], ['deployId', 'c'.repeat(24)], ['commit', 'c'.repeat(40)],
    ['run', '22345678-1234-4234-8234-123456789abc'], ['branch', 'main'], ['diagnosticOnly', false], ['acceptancePassed', true], ['missingNames', []]]) {
    assert.throws(() => validateS20Manifest({ ...manifest(), [key]: value }, identity));
  }
});

test('bounds 1..10, unique names, traversal, per-file/total limits and hashes', () => {
  assert.throws(() => validateS20Entries([]));
  assert.equal(validateS20Entries(S20_NAMES.map(name => entry(name))).length, 0);
  assert.throws(() => validateS20Entries([...S20_NAMES.map(name => entry(name)), entry()]));
  assert.throws(() => validateS20Entries([entry(), entry()]));
  for (const name of ['../disclosure-professional-375.png', '/disclosure-professional-375.png',
    'C:\\disclosure-professional-375.png', 'nested/disclosure-professional-375.png',
    'nested\\disclosure-professional-375.png', 'receipt.json', 'disclosure-professional-376.png', 's20-rejected-upload-320.png']) {
    assert.throws(() => validateS20Entries([entry(name)]));
  }
  for (const size of [0, -1, 0.5, NaN, Infinity, S20_FILE_LIMIT + 1]) assert.throws(() => validateS20Entries([entry(undefined, size)]));
  validateS20Entries(S20_NAMES.slice(0, 3).map(name => entry(name, S20_FILE_LIMIT)));
  assert.equal(S20_TOTAL_LIMIT, S20_FILE_LIMIT * 3);
  assert.throws(() => validateS20Entries(S20_NAMES.slice(0, 4).map(name => entry(name, S20_FILE_LIMIT))));
  assert.throws(() => validateS20Entries([{ ...entry(), sha256: 'bad' }]));
  verifyS20Bytes(entry(), bytes);
  assert.throws(() => verifyS20Bytes(entry(), Buffer.from('x')));
  const changed = Buffer.from(bytes); changed[0] ^= 1;
  assert.throws(() => verifyS20Bytes(entry(), changed), /hash mismatch/);
});

test('collects only allowed existing subset, never unrelated artifacts; empty/missing is structural', async t => {
  const directory = await temporary(t);
  assert.deepEqual(await collectS20Artifacts(directory), []);
  assert.deepEqual(await collectS20Artifacts(path.join(directory, 'not-created')), []);
  await writeFile(path.join(directory, S20_NAMES[0]), bytes);
  await writeFile(path.join(directory, 'receipt.json'), 'private unrelated material');
  const files = await collectS20Artifacts(directory);
  assert.equal(files.length, 1);
  assert.deepEqual(files[0], { ...entry(), bytes });
  await assert.rejects(collectS20Artifacts(`${directory}/../${path.basename(directory)}`), /Traversal/);
  await mkdir(path.join(directory, S20_NAMES[1]));
  await assert.rejects(collectS20Artifacts(directory), /Invalid screenshot file/);
});

test('zero images yields explicit false/skipped without manifest; subset remains diagnostic', () => {
  const empty = prepareS20Export(identity, []);
  assert.equal(empty.manifest, null);
  assert.equal(empty.receipt.exported, false);
  assert.equal(empty.receipt.acceptancePassed, false);
  assert.equal(empty.receipt.phase, 'evidence-export-skipped');
  assert.deepEqual(empty.receipt.missingNames, S20_NAMES);
  const subset = prepareS20Export(identity, [entry()]);
  assert.equal(subset.receipt.exported, true);
  assert.equal(subset.receipt.acceptancePassed, false);
  assert.deepEqual(subset.manifest, manifest());
});

test('actual sparse file and aggregate size limits reject before upload', async t => {
  const directory = await temporary(t);
  await writeFile(path.join(directory, S20_NAMES[0]), bytes);
  await truncate(path.join(directory, S20_NAMES[0]), S20_FILE_LIMIT + 1);
  await assert.rejects(collectS20Artifacts(directory), /Invalid screenshot file/);
  for (const name of S20_NAMES.slice(0, 4)) {
    await writeFile(path.join(directory, name), bytes);
    await truncate(path.join(directory, name), S20_FILE_LIMIT);
  }
  await assert.rejects(collectS20Artifacts(directory));
});

test('rejects source symlink and linked directory ancestors', async t => {
  const directory = await temporary(t);
  const real = path.join(directory, 'real'); await mkdir(real);
  await writeFile(path.join(real, S20_NAMES[0]), bytes);
  const linked = path.join(directory, 'linked');
  await symlink(real, linked, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(collectS20Artifacts(linked), /Symlinks/);
  // Directory junction under an allowed filename must also be refused as a link.
  await symlink(real, path.join(real, S20_NAMES[1]), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(collectS20Artifacts(real), /Symlinks/);
});

test('reader verifies every hash before saving, writes exclusively, and reports missing without PASS', async t => {
  const directory = await temporary(t);
  const root = path.join(directory, 'downloads');
  const receipt = await readS20Artifacts(storeFor(manifest()), identity, root);
  assert.equal(receipt.hashesVerified, true); assert.equal(receipt.acceptancePassed, false);
  assert.equal(receipt.diagnosticOnly, true); assert.equal('passed' in receipt, false);
  assert.deepEqual(receipt.missingNames, S20_NAMES.slice(1));
  assert.deepEqual(await readFile(path.join(receipt.directory, S20_NAMES[0])), bytes);
  assert.deepEqual(JSON.parse(await readFile(path.join(receipt.directory, 'manifest.json'), 'utf8')), manifest());
  await assert.rejects(readS20Artifacts(storeFor(manifest()), identity, root), { code: 'EEXIST' });
  for (const [index, value, content] of [
    [0, null, bytes], [1, { ...manifest(), commit: 'c'.repeat(40) }, bytes],
    [2, manifest(), Buffer.from('bad')], [3, manifest(), null], [4, manifest([]), bytes],
    [5, manifest([entry(), entry(S20_NAMES[1])]), Buffer.from('different same length data')],
  ]) {
    const rejectedRoot = path.join(directory, `rejected-${index}`);
    await assert.rejects(readS20Artifacts(storeFor(value, content), identity, rejectedRoot));
    await absent(rejectedRoot);
  }
  // First file succeeds, second hash fails: still no directory created.
  const two = manifest([entry(), entry(S20_NAMES[1])]);
  const store = { async get(key) { return key.endsWith('/manifest.json') ? two : key.endsWith(S20_NAMES[0]) ? bytes : Buffer.alloc(bytes.length); } };
  const finalRoot = path.join(directory, 'last-file-corrupt');
  await assert.rejects(readS20Artifacts(store, identity, finalRoot), /hash mismatch/);
  await absent(finalRoot);
});

test('reader refuses traversal and linked output ancestry; write methods rejected before network', async t => {
  const directory = await temporary(t);
  const real = path.join(directory, 'real'); await mkdir(real);
  const linked = path.join(directory, 'linked');
  await symlink(real, linked, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(readS20Artifacts(storeFor(manifest()), identity, path.join(linked, 'new')), /Symlinks/);
  await absent(path.join(real, 'new'));
  await assert.rejects(readS20Artifacts(storeFor(manifest()), identity, `${directory}/../escape`), /Traversal/);
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    assert.throws(() => s20ReadOnlyFetch('https://invalid.example', { method }), /GET\/HEAD/);
  }
  assert.throws(() => s20ReadOnlyFetch(new Request('https://invalid.example', { method: 'POST' })), /GET\/HEAD/);
});

test('all ten hashes verified and saved still does not assert acceptance', async t => {
  const directory = await temporary(t);
  const complete = manifest(S20_NAMES.map(name => entry(name)));
  const receipt = await readS20Artifacts(storeFor(complete), identity, path.join(directory, 'complete'));
  assert.equal(receipt.files, 10); assert.deepEqual(receipt.missingNames, []);
  assert.equal(receipt.acceptancePassed, false);
  for (const name of S20_NAMES) assert.deepEqual(await readFile(path.join(receipt.directory, name)), bytes);
});

test('read-only fetch enforces actual streamed bytes, including absent Content-Length', async () => {
  // data: URLs exercise the real Fetch/Response stream without any remote request.
  const small = await s20ReadOnlyFetch('data:application/octet-stream;base64,' + bytes.toString('base64'));
  assert.deepEqual(Buffer.from(await small.arrayBuffer()), bytes);
  const payload = Buffer.alloc(S20_FILE_LIMIT + 1);
  const response = await s20ReadOnlyFetch('data:application/octet-stream;base64,' + payload.toString('base64'));
  await assert.rejects(response.arrayBuffer(), /exceeds 10MB/);
});
