import assert from 'node:assert/strict';

export function assertS20StagingBlobsTarget(env: Record<string, string | undefined> = process.env, globalContext: unknown =
  (globalThis as typeof globalThis & { netlifyBlobsContext?: unknown }).netlifyBlobsContext) {
  const encoded = globalContext || env.NETLIFY_BLOBS_CONTEXT;
  assert.ok(typeof encoded === 'string' && encoded.length < 32768, 'Missing bounded Blobs context');
  let context;
  try { context = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')); }
  catch { throw new Error('Invalid Blobs context'); }
  assert.equal(context?.siteID, '6b8c43fb-6083-450a-9b85-46a820fb6358', 'Blobs site must be staging');
  assert.ok(typeof context.token === 'string' && context.token.length > 0, 'Blobs credential required');
  for (const key of ['apiURL', 'edgeURL', 'uncachedEdgeURL']) {
    if (context[key] === undefined) continue;
    let endpoint;
    try { endpoint = new URL(context[key]); } catch { throw new Error('Invalid Blobs endpoint'); }
    assert.ok(endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password && !endpoint.hash && !endpoint.search && !endpoint.port,
      'Provider HTTPS endpoint required');
    assert.ok(endpoint.hostname === 'api.netlify.com' || endpoint.hostname.endsWith('.blobs.netlify.com'), 'Unexpected Blobs endpoint');
  }
}
