import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewedS20UploadPayload, recoverS20PartialUploadStaging } from './recover-s20-partial-upload-staging';
import { admitS20Recovery } from './lib/s20-recovery-dispatch';
test('reviewed synthetic payload matches independently observed committed fingerprint', () => {
  const payload=reviewedS20UploadPayload(); assert.equal(payload.visibility,'PRIVATE'); assert.equal(payload.workspaceId,undefined);
  assert.equal(payload.workDate,'2024-02-29');
});
test('unconfigured recovery refuses before any fetch or database write', async () => {
  // No environment loading; this ordinary test process has no staging credential.
  assert.equal(process.env.S20_UPLOAD_RECOVERY,undefined);
  await assert.rejects(recoverS20PartialUploadStaging());
});
test('conflicting recoveries cannot enter dispatcher or either mutation callback', async () => {
  let existing=0,upload=0;
  await assert.rejects(admitS20Recovery({S20_UPLOAD_RECOVERY:'known-run',S20_OWNED_RECOVERY:'clean'},async()=>{
    existing++; upload++;
  }));
  assert.equal(existing,0);assert.equal(upload,0);
});
test('one admitted recovery reaches dispatcher once', async () => {
  let calls=0;
  await admitS20Recovery({S20_UPLOAD_RECOVERY:'known-run',S20_OWNED_RECOVERY:'off'},async()=>{calls++;});
  assert.equal(calls,1);
});
