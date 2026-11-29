import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { getStore } from '@netlify/blobs';
import { assertWorkspaceAdministrationTestTarget } from './lib/workspace-administration-test-target';
import { cleanS20PartialUpload } from './lib/s20-partial-upload-cleanup';
import { verifyPartialUpload } from './test-s20-partial-upload-browser';
import { assertS20StagingBlobsTarget } from './lib/s20-staging-blobs-target';

export async function verifyS20PartialUploadStaging() {
  const origin = 'https://terraqo-platform-staging.netlify.app';
  assert.equal(assertWorkspaceAdministrationTestTarget(process.env, origin), 'staging');
  assert.equal(process.env.NETLIFY, 'true');
  const target = process.env.S20_UPLOAD_DIAGNOSTIC_TARGET || '';
  assert.match(target, /^[a-f0-9]{40}\/[a-f0-9]{24}$/);
  const run = process.env.S20_UPLOAD_RUN || '';
  assert.match(run, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(process.env.S20_UPLOAD_CONFIRM, 'synthetic-upload/' + run);
  for (const [key, value] of Object.entries(process.env))
    if (/^S\d+_.*(?:GATE|DIAGNOSTIC_TARGET|RECOVERY)$/.test(key) && key !== 'S20_UPLOAD_DIAGNOSTIC_TARGET')
      assert.equal(value, 'off', 'Conflicting staging mode');
  const [commit, deployId] = target.split('/');
  async function marker() {
    const response = await fetch(origin + '/__terraqo_s22_candidate.json', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { kind: 'workspace-administration', siteId: process.env.SITE_ID, commit, deployId });
  }
  await marker();
  assertS20StagingBlobsTarget();
  const owner = 's20-upload-owner-' + run, peer = 's20-upload-peer-' + run, seed = 's20-upload-seed-' + run;
  const draftKey = createHash('sha256').update(owner).digest('hex');
  const drafts = getStore({ name: 'terraqo-private-worklog-drafts', consistency: 'strong' });
  assert.equal(await drafts.getMetadata(draftKey), null, 'Fresh draft key required');
  console.log(JSON.stringify({ gate: 's20-partial-upload', phase: 'intent', run, commit, deployId }));
  let cleaned = false;
  const receipt = await verifyPartialUpload(origin, { run, output: 'output/s20-partial-upload/' + run,
    cleanup: async (db, observed) => {
      const observer = new PrismaClient();
      try {
        const result = await cleanS20PartialUpload(db, { run, owner, peer, seed,
          title: 'Recuperación parcial sintética ' + run, ...observed,
          mode: observed.complete ? 'complete' : 'partial' }, { observer, commit: true });
        assert.equal(result.status, 'deleted');
        if (result.status !== 'deleted') throw new Error('Cleanup not committed');
        // Only synthetic storage descriptors. No draft contents, credentials or
        // session tokens enter logs. The operator still proves independent DB
        // absence and metadata/hash ownership before deleting these exact keys.
        console.log(JSON.stringify({ gate: 's20-partial-upload', phase: 'owned-storage', run,
          graphDigest: result.graphDigest, media: result.media, draftKey }));
        cleaned = true;
      } finally { await observer.$disconnect(); }
    } });
  assert.equal(receipt.passed, true); assert.ok(cleaned);
  await marker();
  console.log(JSON.stringify({ gate: 's20-partial-upload', passed: true, run, commit, deployId,
    fault: 'browser-before-second-dispatch', cleanup: 'independent-readback-operator-owned-blobs' }));
}
