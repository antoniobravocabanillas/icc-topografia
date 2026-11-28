import assert from 'node:assert/strict';
import { partitionFailureMetadata } from './lib/s17-partition-failure';
assert.deepEqual(partitionFailureMetadata(new Error('PRIVATE password=secret')), { code: 'PARTITION_ERROR' });
const e = Object.assign(new Error('PRIVATE'), { code: 'P2028', stack: 'Error PRIVATE\n at clean (C:/private/scripts/lib/s17-partition-cleanup.ts:80:12)' });
assert.deepEqual(partitionFailureMetadata(e), { code: 'P2028', location: 's17-partition-cleanup.ts:80:12' });
assert.deepEqual(partitionFailureMetadata(e, true), { code: 'JOURNEY_BUDGET', location: 's17-partition-cleanup.ts:80:12' });
assert.deepEqual(partitionFailureMetadata(Object.assign(new Error('PRIVATE'), { code: 'secret-value', actual: 'secret', expected: 200 })), { code: 'PARTITION_ERROR', expected: 200 });
console.log('PASS partition diagnostics contain only fixed codes, source locations and numeric statuses');
