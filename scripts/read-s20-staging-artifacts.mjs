import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getDeployStore } from '@netlify/blobs';
import { tsImport } from 'tsx/esm/api';

const { S20_SITE_ID, S20_BRANCH, S20_STORE, validateS20Identity, validateS20Manifest,
  S20_FILE_LIMIT, verifyS20Bytes, assertS20PlainPath } = await tsImport('./lib/s20-hosted-artifacts.ts', import.meta.url);

export function s20ReadOnlyFetch(url, init) {
  const method = (init?.method || (url instanceof Request ? url.method : 'GET')).toUpperCase();
  assert.ok(['GET', 'HEAD'].includes(method), 'Readback permits GET/HEAD only');
  return fetch(url, { ...init, method, redirect: 'error', signal: AbortSignal.timeout(30000) }).then(response => {
    if (!response.body || method === 'HEAD') return response;
    let bytes = 0;
    const bounded = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        assert.ok(bytes <= S20_FILE_LIMIT, 'Readback response exceeds 10MB');
        controller.enqueue(chunk);
      },
    }));
    return new Response(bounded, { status: response.status, statusText: response.statusText, headers: response.headers });
  });
}

/** Verify the entire batch before creating any destination. No acceptance inference. */
export async function readS20Artifacts(store, identity, outputRoot = 'output/s20-hosted-download') {
  validateS20Identity(identity);
  const manifest = validateS20Manifest(await store.get(`${identity.run}/manifest.json`, { type: 'json' }), identity);
  const files = [];
  for (const file of manifest.files) {
    const content = await store.get(`${identity.run}/${file.name}`, { type: 'arrayBuffer' });
    assert.ok(content, 'Missing screenshot');
    const bytes = Buffer.from(content);
    verifyS20Bytes(file, bytes);
    files.push({ name: file.name, bytes });
  }
  // Check existing ancestors before mkdir; refuse symlink redirection of local evidence.
  assert.ok(!outputRoot.split(/[\\/]/).includes('..'), 'Traversal is forbidden');
  const root = path.resolve(outputRoot);
  let ancestor = root;
  while (true) {
    try { await assertS20PlainPath(ancestor); break; }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      ancestor = path.dirname(ancestor);
    }
  }
  await mkdir(root, { recursive: true });
  await assertS20PlainPath(root);
  const directory = path.join(root, identity.run);
  await mkdir(directory); // Exclusive: EEXIST also rejects a pre-existing link or directory.
  await assertS20PlainPath(directory);
  for (const file of files) await writeFile(path.join(directory, file.name), file.bytes, { flag: 'wx', mode: 0o600 });
  await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
  return { directory, files: files.length, hashesVerified: true, diagnosticOnly: true,
    acceptancePassed: false, missingNames: manifest.missingNames, ...identity };
}

export async function main() {
  const [deployId, run, commit, ...extra] = process.argv.slice(2);
  assert.equal(extra.length, 0);
  const identity = { deployId, run, commit }; validateS20Identity(identity);
  assert.ok(!process.env.NETLIFY_BLOBS_CONTEXT && !process.env.NETLIFY && !process.env.DEPLOY_ID, 'Run outside the build');
  // Operator authority stays in this process, never passed to a build or exported.
  const require = createRequire(new URL('../node_modules/netlify-cli/package.json', import.meta.url));
  const { getAPIToken } = await import(pathToFileURL(require.resolve('@netlify/dev-utils')).href);
  const token = await getAPIToken();
  assert.ok(token, 'Missing operator token');
  const apiGet = async endpoint => {
    const response = await s20ReadOnlyFetch(`https://api.netlify.com/api/v1/${endpoint}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.ok(response.ok, 'Identity read failed'); return response.json();
  };
  const deploy = await apiGet(`deploys/${deployId}`);
  assert.equal(deploy.site_id, S20_SITE_ID); assert.equal(deploy.commit_ref, commit); assert.equal(deploy.branch, S20_BRANCH);
  const site = await apiGet(`sites/${S20_SITE_ID}`);
  assert.equal(site.id, S20_SITE_ID); assert.equal(site.name, 'terraqo-platform-staging');
  assert.equal(site.functions_region, 'us-east-1');
  const store = getDeployStore({ name: S20_STORE, deployID: deployId, siteID: S20_SITE_ID,
    token, region: site.functions_region, fetch: s20ReadOnlyFetch });
  console.log(JSON.stringify(await readS20Artifacts(store, identity)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error('S20 diagnostic evidence read failed', { code: error.code || 'READ_REJECTED', acceptancePassed: false });
    process.exitCode = 1;
  });
}
