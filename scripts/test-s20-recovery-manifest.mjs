import assert from 'node:assert/strict';
import { classifyKnownRecoveryRows, sealRecoveryManifest, verifyRecoveryManifest } from './lib/s20-recovery-manifest.mjs';

const rows = [1, 2].map(id => ({ table: 'synthetic', primaryKey: [id], fingerprint: `hash${id}` }));
assert.equal(classifyKnownRecoveryRows(rows, null), 'unknown');
assert.equal(classifyKnownRecoveryRows(rows, []), 'known-rows-absent');
assert.equal(classifyKnownRecoveryRows(rows, [...rows].reverse()), 'intact');
assert.equal(classifyKnownRecoveryRows(rows, [rows[0]]), 'partial');
assert.equal(classifyKnownRecoveryRows(rows, [{ ...rows[0], fingerprint: 'changed' }]), 'changed');
assert.equal(classifyKnownRecoveryRows(rows, [{ ...rows[0], primaryKey: [3] }]), 'changed');
assert.throws(() => classifyKnownRecoveryRows([], []));
assert.throws(() => classifyKnownRecoveryRows([rows[0], rows[0]], rows));
const manifest = { deletionAuthorized: false, rows };
const sealed = sealRecoveryManifest(manifest);
assert.deepEqual(verifyRecoveryManifest(sealed), manifest);
assert.throws(() => verifyRecoveryManifest({ ...sealed, rows: [] }));
assert.throws(() => sealRecoveryManifest({ ...manifest, deletionAuthorized: true }));
console.log('S20 recovery manifest: integrity, ambiguity and partial removal checks passed');
