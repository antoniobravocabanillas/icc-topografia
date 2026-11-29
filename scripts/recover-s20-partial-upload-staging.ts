import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PrismaClient } from '@prisma/client';
import { assertWorkspaceAdministrationTestTarget } from './lib/workspace-administration-test-target';
import { cleanS20PartialUpload, type S20ExpectedMedia } from './lib/s20-partial-upload-cleanup';
import { sanitizeWorklogEvidenceImage } from '../lib/server/worklog-media-security';
import { terraqoWorklogCreateSchema } from '../lib/validations/terraqo';
import { worklogCreateOperationFingerprint } from '../lib/terraqo/worklog-create-operation';

// Reviewed synthetic run only. No environment-selected actors, SQL or adoption
// of unknown records. This closes failed-run cleanup, never acceptance.
export function reviewedS20UploadPayload() {
  const payload = terraqoWorklogCreateSchema.parse({ type:'FIELD_UPDATE',visibility:'PRIVATE',workDate:'2024-02-29',
    title:'Recuperación parcial sintética 3f2b357d-f0ae-403d-a98f-0d2c6a580cae',summary:'Se revisaron los niveles y se comprobó la cota del eje.',
    outcome:'La cota coincide con el plano de control.',skills:[],evidenceUrls:[],responsibilities:[],methods:[],tools:[] });
  assert.equal(worklogCreateOperationFingerprint(payload), '1d46df11f88251eb5051190c76be2beb29d0f530e5e9ca7f54d6f0dda0718a15');
  return payload;
}
export async function recoverS20PartialUploadStaging() {
  const run = '3f2b357d-f0ae-403d-a98f-0d2c6a580cae';
  const origin = 'https://terraqo-platform-staging.netlify.app';
  assert.equal(assertWorkspaceAdministrationTestTarget(process.env, origin), 'staging');
  assert.equal(process.env.NETLIFY, 'true');
  assert.equal(process.env.S20_UPLOAD_RECOVERY, run);
  assert.equal(process.env.S20_UPLOAD_DIAGNOSTIC_TARGET, 'off');
  assert.equal(process.env.S20_UPLOAD_RECOVERY_CONFIRM, 'known-failed-run/' + run);
  for (const [key, value] of Object.entries(process.env))
    if (/^S\d+_.*(?:GATE|DIAGNOSTIC_TARGET|RECOVERY)$/.test(key) && key !== 'S20_UPLOAD_RECOVERY')
      assert.equal(value, 'off');
  const response = await fetch(origin + '/__terraqo_s22_candidate.json', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {kind:'workspace-administration',siteId:process.env.SITE_ID,
    commit:'8091c8bdca8efce4eec36ceebce80dd2da5b0bcc',deployId:'6b0a941223ba0d27e1b2e5ff'});
  // The known build exited at this provider-recorded time. Both application
  // mutations are synchronous, await persistence/reputation and do not enqueue
  // a background job. Require >5 minutes beyond the 60s provider ceiling.
  assert.ok(Date.now() >= Date.parse('2026-11-29T03:28:48.227Z') + 5 * 60_000);
  const owner = 's20-upload-owner-' + run, peer = 's20-upload-peer-' + run;
  const payload = reviewedS20UploadPayload();
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const expectedMedia = await Promise.all(['nivelacion.webp','replanteo.webp'].map(async name => {
    const bytes = await readFile('scripts/fixtures/public-archive/media/' + name);
    const clean = await sanitizeWorklogEvidenceImage({bytes,claimedContentType:'image/webp',fileName:name});
    return {sourceSha256:digest(bytes),storedSha256:digest(clean.bytes),size:clean.bytes.length,fileName:clean.fileName,contentType:clean.contentType};
  })) as [S20ExpectedMedia,S20ExpectedMedia];
  const db = new PrismaClient(), observer = new PrismaClient();
  try {
    const result = await cleanS20PartialUpload(db,{run,owner,peer,seed:'s20-upload-seed-'+run,title:payload.title,payload,
      operationKey:'d31a163d-ba84-4b3b-aeee-1a95e19e9d09',worklogId:'cmx1a31ug0001jn098ep4qzb1',expectedMedia,mode:'complete'},
      {observer,commit:true});
    assert.equal(result.status,'deleted');
    if(result.status!=='deleted') throw new Error('Recovery not committed');
    console.log(JSON.stringify({gate:'s20-partial-upload',phase:'owned-storage',run,graphDigest:result.graphDigest,
      media:result.media,draftKey:createHash('sha256').update(owner).digest('hex')}));
    console.log(JSON.stringify({gate:'s20-upload-recovery',run,passed:true,cleanup:'independent-readback-operator-owned-blobs',acceptancePassed:false}));
  } finally { await observer.$disconnect(); await db.$disconnect(); }
}
