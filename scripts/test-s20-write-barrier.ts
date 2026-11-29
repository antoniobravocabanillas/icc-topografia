import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import { S20Failures, S20WriteBarrier, s20PageWriteCategory } from './lib/s20-write-barrier';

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

test('successful headers do not authorize cleanup until finished is explicitly awaited', async () => {
  const barrier = new S20WriteBarrier(), request = {}; let calls = 0, waited = false;
  let finish!: (value: null) => void;
  const body = new Promise<null>(resolve => { finish = resolve; });
  barrier.begin(request, 'api-evidence');
  barrier.response(request, true, async () => { waited = true; return body; });
  // Even a requestfinished event cannot bypass the explicit finished() wait.
  barrier.complete(request);
  await assert.rejects(barrier.cleanup(async () => { calls++; }));
  assert.equal(waited, true); assert.equal(calls, 0);
  finish(null); await barrier.settle(1000);
  await barrier.cleanup(async () => { calls++; }); assert.equal(calls, 1);
});

test('failed finished result or rejection remains sticky after requestfinished', async () => {
  for (const rejects of [false, true]) {
    const barrier = new S20WriteBarrier(), request = {}; let calls = 0;
    barrier.begin(request, 'api-evidence');
    barrier.response(request, true, async () => {
      if (rejects) throw new Error('secret transport detail');
      return new Error('secret transport detail');
    });
    barrier.complete(request);
    await assert.rejects(barrier.settle(1000));
    await assert.rejects(barrier.cleanup(async () => { calls++; }));
    assert.equal(calls, 0); assert.ok(!JSON.stringify(barrier.diagnostics()).includes('secret'));
  }
});

test('bounded drain deadline remains sticky even after late acknowledgement', async () => {
  const barrier = new S20WriteBarrier(), request = {}; let calls = 0;
  barrier.begin(request, 'api-create');
  await assert.rejects(barrier.settle(20), /deadline/);
  barrier.complete(request);
  await assert.rejects(barrier.cleanup(async () => { calls++; })); assert.equal(calls, 0);
  assert.ok(barrier.diagnostics().events.some(event => event.event === 'deadline'));
});

test('writers added during drain are also awaited; late writers still deny cleanup', async () => {
  const barrier = new S20WriteBarrier(), first = {}, second = {}, late = {};
  barrier.begin(first);
  const draining = barrier.settle(1000);
  barrier.begin(second, 'api-auth'); barrier.complete(first);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(barrier.diagnostics().pending, { 'api-auth': 1 });
  barrier.complete(second); await draining;
  barrier.begin(late, 'api-auth');
  let calls = 0;
  await assert.rejects(barrier.cleanup(async () => { calls++; })); assert.equal(calls, 0);
});

test('fixed categories never exempt unknown RSC actions or API paths carrying RSC headers', async () => {
  const origin = 'http://127.0.0.1:1234';
  const request = (pathname: string, method = 'POST') => ({
    url: () => origin + pathname, method: () => method, headers: () => ({ 'next-action': 'secret-action-id' }),
  });
  assert.equal(s20PageWriteCategory(request('/portal/bitacora?private=secret'), origin), 'rsc-unknown');
  assert.equal(s20PageWriteCategory(request('/api/auth/presence'), origin), 'api-auth');
  assert.equal(s20PageWriteCategory(request('/api/terraqo/worklog/id/evidence'), origin), 'api-evidence');
  assert.equal(s20PageWriteCategory(request('/api/unknown'), origin), 'api-other');
  assert.equal(s20PageWriteCategory(request('/portal/bitacora', 'GET'), origin), undefined);
  const barrier = new S20WriteBarrier(), token = {}; let calls = 0;
  barrier.begin(token, s20PageWriteCategory(request('/portal/bitacora'), origin)); barrier.failed(token);
  await assert.rejects(barrier.cleanup(async () => { calls++; })); assert.equal(calls, 0);
});

test('bounded diagnostics and separate cleanup failure preserve primary identity without secret output', () => {
  const barrier = new S20WriteBarrier();
  for (let index = 0; index < 120; index++) { const token = {}; barrier.begin(token, 'api-auth'); barrier.complete(token); }
  assert.equal(barrier.diagnostics().events.length, 96); assert.equal(barrier.diagnostics().droppedEvents, 144);
  const failures = new S20Failures(), primary = new Error('credential=secret');
  failures.capture(primary, 'journey', 'replay');
  failures.capture(new Error('cleanup secret SQL'), 'cleanup', 'cleanup');
  failures.capture(new Error('connection secret'), 'disconnect', 'disconnect');
  assert.throws(() => failures.throwIfAny(), error => error === primary);
  assert.deepEqual(failures.diagnostics().map(({ stage, phase, kind }) => ({ stage, phase, kind })), [
    { stage: 'journey', phase: 'replay', kind: 'error' },
    { stage: 'cleanup', phase: 'cleanup', kind: 'error' },
    { stage: 'disconnect', phase: 'disconnect', kind: 'error' },
  ]);
  assert.ok(failures.diagnostics().every(failure => failure.site?.file === 'test-s20-write-barrier.ts'));
  assert.ok(!JSON.stringify(failures.diagnostics()).includes('secret'));
  const filtered = new S20Failures(), external = new Error('secret');
  external.stack = 'Error: secret\n    at failure (https://secret.invalid/private.ts:1:2)';
  filtered.capture(external, 'journey', 'replay');
  assert.deepEqual(filtered.diagnostics(), [{ stage: 'journey', phase: 'replay', kind: 'error' }]);
  const cleanupOnly = new S20Failures(), cleanup = new Error('cleanup');
  cleanupOnly.capture(cleanup, 'cleanup', 'cleanup');
  assert.throws(() => cleanupOnly.throwIfAny(), error => error === cleanup);
  const thrownUndefined = new S20Failures(); thrownUndefined.capture(undefined, 'journey', 'retry');
  let caught = false;
  try { thrownUndefined.throwIfAny(); } catch (error) { caught = true; assert.equal(error, undefined); }
  assert.equal(caught, true);
});

test('loopback Chromium: body drain before reload/close; real API ACK loss and page abort deny cleanup', { timeout: 30000 }, async () => {
  let releaseBody: (() => void) | undefined;
  let acceptedWrites = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.setHeader('content-type', 'text/html'); res.end('<title>S20 local lifecycle</title>'); return; }
    for await (const chunk of req) void chunk;
    acceptedWrites++;
    if (req.url === '/api/lost-ack') { req.socket.destroy(); return; }
    if (req.url === '/api/rejected') { res.writeHead(503); res.end('synthetic rejection'); return; }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.write('accepted');
    releaseBody = () => res.end(' complete');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage(); page.setDefaultTimeout(5000);
    // Entire test is loopback-only, including browser subresources.
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    let barrier = new S20WriteBarrier();
    page.on('request', request => { const category = s20PageWriteCategory(request, origin); if (category) barrier.begin(request, category); });
    page.on('response', response => barrier.response(response.request(), response.ok(), () => response.finished()));
    page.on('requestfinished', request => barrier.complete(request));
    page.on('requestfailed', request => barrier.failed(request));
    await page.goto(origin);
    for (const boundary of ['reload', 'close'] as const) {
      barrier.setPhase(boundary === 'reload' ? 'reload-pending' : 'close');
      const headers = page.waitForResponse(response => response.request().method() === 'POST');
      await page.evaluate(() => { void fetch('/api/terraqo/worklog/id/evidence', { method: 'POST', body: 'synthetic' }).then(response => response.text()).catch(() => {}); });
      await headers;
      let cleaned = 0, settled = false;
      const drain = barrier.settle(5000).then(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve, 25)); assert.equal(settled, false);
      await assert.rejects(barrier.cleanup(async () => { cleaned++; })); assert.equal(cleaned, 0);
      assert.ok(releaseBody); releaseBody(); await drain;
      if (boundary === 'reload') await page.reload();
      else await page.close();
      await barrier.cleanup(async () => { cleaned++; }); assert.equal(cleaned, 1);
    }
    for (const category of ['api-login', 'api-replay'] as const) {
      barrier = new S20WriteBarrier(); const before = acceptedWrites; let cleaned = 0;
      await assert.rejects(barrier.mutation(() => context.request.post(origin + '/api/lost-ack', {
        data: 'synthetic', timeout: 3000, maxRetries: 0,
      }), category));
      assert.equal(acceptedWrites, before + 1, 'server consumed the actual mutation before dropping ACK');
      await assert.rejects(barrier.cleanup(async () => { cleaned++; })); assert.equal(cleaned, 0);
      const rejected = new S20WriteBarrier();
      await assert.rejects(rejected.mutation(async () => {
        const response = await context.request.post(origin + '/api/rejected', { data: 'synthetic', timeout: 3000 });
        assert.equal(response.status(), 200);
      }, category));
      await assert.rejects(rejected.cleanup(async () => { cleaned++; })); assert.equal(cleaned, 0);
    }
    for (const pathname of ['/api/terraqo/worklog', '/portal/bitacora']) {
      const aborted = await context.newPage(), blocked = new S20WriteBarrier();
      aborted.on('request', request => { const category = s20PageWriteCategory(request, origin); if (category) blocked.begin(request, category); });
      aborted.on('response', response => blocked.response(response.request(), response.ok(), () => response.finished()));
      aborted.on('requestfinished', request => blocked.complete(request));
      aborted.on('requestfailed', request => blocked.failed(request));
      await aborted.goto(origin);
      const headers = aborted.waitForResponse(response => response.request().method() === 'POST');
      await aborted.evaluate(url => { void fetch(url, { method: 'POST', headers: { 'Next-Action': 'synthetic' } }).then(response => response.text()).catch(() => {}); }, pathname);
      await headers;
      // Deliberately reproduce the old order: closing an acknowledged but
      // unfinished transport is still uncertainty, including unknown RSC POST.
      await aborted.close();
      await assert.rejects(blocked.settle(1000));
      let cleaned = 0;
      await assert.rejects(blocked.cleanup(async () => { cleaned++; })); assert.equal(cleaned, 0);
    }
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
