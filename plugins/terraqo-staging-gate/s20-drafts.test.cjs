/* eslint-disable @typescript-eslint/no-require-imports -- Isolated CommonJS hook test. */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
test('draft diagnostic never publishes and requires exact cleaned single receipt', async () => {
  const env = { SITE_ID: '6b8c43fb-6083-450a-9b85-46a820fb6358', PLATFORM_STAGING_CLOUD_PHASE: 'workspace-administration',
    S20_DRAFT_RUN: '11111111-1111-4111-8111-111111111111', S20_DRAFT_DIAGNOSTIC_TARGET: 'a'.repeat(40) + '/' + 'b'.repeat(24) };
  const receipt = { gate: 's20-drafts', passed: true, run: env.S20_DRAFT_RUN, commit: 'a'.repeat(40), deployId: 'b'.repeat(24), cleanup: 'independent-readback-operator-owned-tombstone', secret: 'DO_NOT_PRINT' };
  for (const [status, values, expected] of [[0,[receipt],'cancel'],[1,[receipt],'fail'],[0,[],'fail'],[0,[receipt,receipt],'fail'],
    [0,[{...receipt,cleanup:'failed'}],'fail'],[0,[{...receipt,run:'different'}],'fail'],[0,[{...receipt,commit:'c'.repeat(40)}],'fail']]) {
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
