import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertS20StagingBlobsTarget } from './lib/s20-staging-blobs-target';

const valid = { siteID: '6b8c43fb-6083-450a-9b85-46a820fb6358', token: 'synthetic' };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
test('effective SDK context must belong to staging', () => {
  const env = { NETLIFY_BLOBS_CONTEXT: encode(valid) };
  assert.doesNotThrow(() => assertS20StagingBlobsTarget(env, undefined));
  assert.throws(() => assertS20StagingBlobsTarget(env, encode({ ...valid, siteID: 'production' })));
  assert.throws(() => assertS20StagingBlobsTarget({ NETLIFY_BLOBS_CONTEXT: encode({ ...valid, siteID: 'production' }) }, undefined));
  assert.throws(() => assertS20StagingBlobsTarget({}, undefined));
});
test('endpoint overrides cannot redirect storage credentials', () => {
  for (const key of ['apiURL', 'edgeURL', 'uncachedEdgeURL']) {
    for (const endpoint of ['http://127.0.0.1:1234', 'https://api.netlify.com.evil.test', 'https://tenant.netlify.app',
      'https://user:pass@api.netlify.com', 'https://api.netlify.com:444', 'https://api.netlify.com/?token=x'])
      assert.throws(() => assertS20StagingBlobsTarget({ NETLIFY_BLOBS_CONTEXT: encode({ ...valid, [key]: endpoint }) }, undefined));
    for (const endpoint of ['https://api.netlify.com/api/v1', 'https://region.blobs.netlify.com/'])
      assert.doesNotThrow(() => assertS20StagingBlobsTarget({ NETLIFY_BLOBS_CONTEXT: encode({ ...valid, [key]: endpoint }) }, undefined));
  }
});
