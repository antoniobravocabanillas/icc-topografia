import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

/** Fingerprints are change detectors, never authorization or ownership proof. */
export function sealRecoveryManifest(manifest) {
  assert.equal(manifest.deletionAuthorized, false);
  return { ...manifest, digest: createHash('sha256').update(JSON.stringify(manifest)).digest('hex') };
}

export function verifyRecoveryManifest(sealed) {
  const { digest, ...manifest } = sealed;
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(sealRecoveryManifest(manifest).digest, digest, 'Recovery manifest changed');
  return manifest;
}

/** A failed independent read is UNKNOWN, never permission to repeat deletion.
 * This classifies only known rows; absence still needs relationship predicates.
 */
export function classifyKnownRecoveryRows(expected, observed) {
  if (observed === null) return 'unknown';
  assert.ok(expected.length > 0, 'An empty baseline cannot prove cleanup');
  const key = row => JSON.stringify([row.table, row.primaryKey]);
  const before = new Map(expected.map(row => [key(row), row.fingerprint]));
  const after = new Map(observed.map(row => [key(row), row.fingerprint]));
  assert.equal(before.size, expected.length, 'Duplicate expected identity');
  assert.equal(after.size, observed.length, 'Duplicate observed identity');
  if (after.size === 0) return 'known-rows-absent';
  if ([...after].some(([id, hash]) => !before.has(id) || before.get(id) !== hash)) return 'changed';
  return after.size === before.size ? 'intact' : 'partial';
}
