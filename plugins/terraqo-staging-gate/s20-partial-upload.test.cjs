/* eslint-disable @typescript-eslint/no-require-imports -- Isolated CommonJS hook test. */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runWithSafeProgress } = require('./safe-progress.cjs');

test('failed-run recovery never becomes acceptance or publication', async () => {
  const env={SITE_ID:'6b8c43fb-6083-450a-9b85-46a820fb6358',PLATFORM_STAGING_CLOUD_PHASE:'workspace-administration',
    S20_UPLOAD_RECOVERY:'3f2b357d-f0ae-403d-a98f-0d2c6a580cae'};
  const receipt={gate:'s20-upload-recovery',run:env.S20_UPLOAD_RECOVERY,passed:true,acceptancePassed:false,cleanup:'independent-readback-operator-owned-blobs'};
  for(const values of [[receipt],[],[receipt,receipt],[{...receipt,acceptancePassed:true}],[{...receipt,run:'another'}]]){
    const calls=[];
    const context={module:{exports:{}},console:{log:()=>{}},process:{env,execPath:process.execPath,cwd:()=>__dirname},require:name=>{
      if(name==='node:child_process')return{spawnSync:()=>({status:0})};
      if(name==='./production-environment.cjs')return{assertProductionEnvironment:()=>{}};
      if(name==='./safe-progress.cjs')return{runWithSafeProgress:async()=>({status:0,stdout:values.map(JSON.stringify).join('\n'),stderr:''})};
      return require(name);
    }};
    vm.runInNewContext(readFileSync(join(__dirname,'index.cjs'),'utf8'),context);
    await context.module.exports.onPreBuild({utils:{build:{failBuild:()=>calls.push('fail'),cancelBuild:()=>calls.push('cancel')}}});
    assert.deepEqual(calls,[values.length===1&&values[0]===receipt?'cancel':'fail']);
  }
});

test('storage handoff projects bounded synthetic identifiers and hashes only', async () => {
  const input = { gate: 's20-partial-upload', phase: 'owned-storage', run: '11111111-1111-4111-8111-111111111111',
    draftKey: 'd'.repeat(64), graphDigest: 'e'.repeat(64), token: 'PRIVATE',
    media: [{ id: 'media1', worklogId: 'work1', storageKey: 'worklog-evidence/work1/photo.webp',
      size: 100, sourceSha256: 'a'.repeat(64), storedSha256: 'b'.repeat(64), secret: 'PRIVATE' }] };
  const lines = [];
  const result = await runWithSafeProgress(process.execPath, ['-e', 'console.log(' + JSON.stringify(JSON.stringify(input)) + ')'],
    { timeout: 3000, shell: false }, { emit: line => lines.push(line) });
  assert.equal(result.status, 0); assert.equal(lines.length, 1);
  const safe = JSON.parse(lines[0]);
  assert.equal(safe.media[0].storageKey, input.media[0].storageKey);
  assert.equal(safe.draftKey, input.draftKey); assert.ok(!lines[0].includes('PRIVATE'));
});

test('partial upload diagnostic requires one exact cleaned receipt and never publishes', async () => {
  const env = { SITE_ID: '6b8c43fb-6083-450a-9b85-46a820fb6358', PLATFORM_STAGING_CLOUD_PHASE: 'workspace-administration',
    S20_UPLOAD_RUN: '11111111-1111-4111-8111-111111111111', S20_UPLOAD_DIAGNOSTIC_TARGET: 'a'.repeat(40) + '/' + 'b'.repeat(24) };
  const receipt = { gate: 's20-partial-upload', passed: true, run: env.S20_UPLOAD_RUN, commit: 'a'.repeat(40), deployId: 'b'.repeat(24),
    fault: 'browser-before-second-dispatch', cleanup: 'independent-readback-operator-owned-blobs', secret: 'DO_NOT_PRINT' };
  for (const [status, values, expected] of [[0,[receipt],'cancel'],[1,[receipt],'fail'],[0,[],'fail'],[0,[receipt,receipt],'fail'],
    [0,[{...receipt,cleanup:'failed'}],'fail'],[0,[{...receipt,run:'different'}],'fail'],[0,[{...receipt,commit:'c'.repeat(40)}],'fail'],
    [0,[{...receipt,fault:'provider-outage'}],'fail']]) {
    const calls = [], logs = [];
    const context = { module: { exports: {} }, console: { log: x => logs.push(x) }, process: { env, execPath: process.execPath, cwd: () => __dirname },
      require: name => {
        if(name==='node:child_process') return {spawnSync:()=>({status:0})};
        if(name==='./production-environment.cjs') return {assertProductionEnvironment:()=>{}};
        if(name==='./safe-progress.cjs') return {runWithSafeProgress:async()=>({status,stdout:values.map(JSON.stringify).join('\n'),stderr:''})};
        return require(name);
      } };
    vm.runInNewContext(readFileSync(join(__dirname,'index.cjs'),'utf8'),context);
    await context.module.exports.onPreBuild({utils:{build:{failBuild:()=>calls.push('fail'),cancelBuild:()=>calls.push('cancel')}}});
    assert.deepEqual(calls,[expected]); assert.ok(!logs.join('').includes('DO_NOT_PRINT'));
  }
});
