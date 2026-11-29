import assert from 'node:assert/strict';
import { test } from 'node:test';
import { S20WriteBarrier } from './lib/s20-write-barrier';

test('uncertain API login/replay never invokes cleanup', async () => {
  for (const name of ['login', 'replay']) {
    const barrier = new S20WriteBarrier(); let calls = 0;
    await assert.rejects(barrier.mutation(async () => { throw new Error(name + ' ACK lost'); }));
    await assert.rejects(barrier.cleanup(async () => { calls++; }));
    assert.equal(calls, 0);
  }
});
test('pending or failed page writer remains a teardown barrier', async () => {
  const barrier = new S20WriteBarrier(), request = {}; let calls = 0;
  barrier.begin(request);
  await assert.rejects(barrier.cleanup(async () => { calls++; }));
  barrier.failed(request); barrier.complete(request);
  await assert.rejects(barrier.cleanup(async () => { calls++; }));
  assert.equal(calls, 0);
});
test('acknowledged page and API mutations permit one explicit cleanup', async () => {
  const barrier = new S20WriteBarrier(), request = {}; let calls = 0;
  barrier.begin(request); barrier.complete(request);
  assert.equal(await barrier.mutation(async () => 'acknowledged'), 'acknowledged');
  await barrier.cleanup(async () => { calls++; }); assert.equal(calls, 1);
});
