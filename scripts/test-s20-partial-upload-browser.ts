import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { getStore } from '@netlify/blobs';
import bcrypt from 'bcryptjs';
import { chromium, expect as baseExpect } from '@playwright/test';
import { assertWorkspaceAdministrationTestTarget } from './lib/workspace-administration-test-target';
import { sanitizeWorklogEvidenceImage } from '../lib/server/worklog-media-security';
import type { S20ExpectedMedia } from './lib/s20-partial-upload-cleanup';
import { assertS20StagingBlobsTarget } from './lib/s20-staging-blobs-target';
import { S20Failures, S20WriteBarrier, s20PageWriteCategory, type S20Phase } from './lib/s20-write-barrier';

export interface HostedPartialUpload {
  run: string;
  output: string;
  cleanup: (db: PrismaClient, observed: { operationKey?: string; payload?: unknown; worklogId?: string;
    expectedMedia: readonly [S20ExpectedMedia, S20ExpectedMedia]; complete: boolean }) => Promise<void>;
}

export async function verifyPartialUpload(origin: string, hosted?: HostedPartialUpload) {
assert.equal(assertWorkspaceAdministrationTestTarget(process.env, origin), hosted ? 'staging' : 'local');
if (hosted) assertS20StagingBlobsTarget();
if (!hosted) {
assert.equal(process.env.S20_LOCAL_UPLOAD_CONFIRM, 'synthetic-only');
const control = process.env.S20_LOCAL_CONTROL!;
assert.match(control, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
const blobContext = JSON.parse(Buffer.from(process.env.NETLIFY_BLOBS_CONTEXT!, 'base64').toString());
assert.equal(blobContext.siteID, 's20-local-upload');
assert.equal(blobContext.edgeURL, control); assert.equal(blobContext.uncachedEdgeURL, control);
}
const control = process.env.S20_LOCAL_CONTROL!;
const out = hosted?.output ?? process.env.S20_LOCAL_OUTPUT!;
await mkdir(out, { recursive: true });
const expect = baseExpect.configure({ timeout: 60000 });
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const run = hosted?.run ?? randomUUID(), owner = 's20-upload-owner-' + run, peer = 's20-upload-peer-' + run;
const ids = [owner, peer], seed = 's20-upload-seed-' + run;
const title = 'Recuperación parcial sintética ' + run;
const password = randomBytes(24).toString('base64url');
const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const store = getStore({ name: 'terraqo-worklog-evidence', consistency: 'strong' });
const receipt: Record<string, unknown> = { run, passed: false, hosted: !!hosted, fault: hosted ? 'browser-before-second-dispatch' : 'local-provider-restart', dbCleanup: false, blobCleanup: false };
const creations: string[] = [];
let payload: unknown, worklogId: string | undefined, cleanupEligible = false;
const writes = new S20WriteBarrier();
const failures = new S20Failures();
let phase: S20Phase = 'preflight';
function enter(next: S20Phase) { phase = next; writes.setPhase(next); }
function report(error: unknown, stage: Parameters<S20Failures['capture']>[1]) {
  failures.capture(error, stage, phase);
  console.error(JSON.stringify({ gate: 's20-partial-upload', run, failure: failures.diagnostics().at(-1), barrier: writes.diagnostics() }));
}
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const ownedKeys = new Set<string>();
const fixtureNames = ['nivelacion.webp', 'replanteo.webp'];
const files = await Promise.all(fixtureNames.map(async name => {
  const bytes = await readFile(path.resolve('scripts/fixtures/public-archive/media', name));
  const sanitized = await sanitizeWorklogEvidenceImage({ bytes, claimedContentType: 'image/webp', fileName: name });
  return { name, bytes, sourceHash: digest(bytes), storedBytes: sanitized.bytes };
}));
const headers = { Origin: origin };
const options = { headers, maxRedirects: 0, timeout: 60000 };
async function statistics() {
  const response = await fetch(control + '/__s20/stats', { headers: { 'X-S20-Control': process.env.S20_LOCAL_CONTROL_TOKEN! }, redirect: 'error' });
  assert.equal(response.status, 200); return response.json();
}
async function usage() {
  return (await db.terraqoUsageBucket.findUnique({ where: { ownerKey_period_metric: { ownerKey: 'user:' + owner, period: 'retained', metric: 'storage-mb' } } }))?.used ?? 0;
}
try {
  const [role] = await db.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean; owns: boolean }>>`
    SELECT r.rolsuper,r.rolbypassrls,n.nspowner=r.oid AS owns FROM pg_roles r JOIN pg_namespace n ON n.nspname='icc' WHERE r.rolname=current_user`;
  assert.deepEqual(role, { rolsuper: false, rolbypassrls: false, owns: false });
  if (!hosted) assert.equal((await store.list()).blobs.length, 0);
  assert.equal(await db.user.count({ where: { id: { in: ids } } }), 0);
  assert.equal(await db.terraqoProfessionalProfile.count({ where: { id: { in: ids } } }), 0);
  assert.equal(await db.terraqoWorklogEntry.count({ where: { id: seed } }), 0);
  const hash = await bcrypt.hash(password, 10);
  enter('fixture');
  cleanupEligible = true;
  await db.$transaction(async tx => {
    for (const id of ids) await tx.user.create({ data: { id, email: id + '@example.invalid', passwordHash: hash,
      emailVerified: new Date(), terraqoProfessionalProfile: { create: { id } } } });
    // Existing private worklog avoids FIRST-worklog reward issuance in this media test.
    await tx.terraqoWorklogEntry.create({ data: { id: seed, authorId: owner, professionalProfileId: owner,
      title: 'Control sintético previo', summary: 'Control privado para aislar la prueba de carga.', visibility: 'PRIVATE' } });
  });
  browser = await chromium.launch();
  enter('login');
  async function session(id?: string) {
    const ctx = await browser!.newContext({ baseURL: origin, serviceWorkers: 'block', viewport: { width: 375, height: 900 } });
    await ctx.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    if (id) {
      const csrf = await ctx.request.get('/api/auth/csrf', options);
      assert.equal(csrf.status(), 200);
      const csrfToken = (await csrf.json()).csrfToken;
      await writes.mutation(async () => {
        const login = await ctx.request.post('/api/auth/callback/credentials', { ...options, headers: { ...headers, 'X-Auth-Return-Redirect': '1' },
          form: { csrfToken, email: id + '@example.invalid', password, callbackUrl: origin + '/portal' } });
        assert.equal(login.status(), 200);
        assert.equal((await (await ctx.request.get('/api/auth/session', options)).json()).user?.id, id);
      }, 'api-login');
    }
    return ctx;
  }
  const writer = await session(owner), other = await session(peer), anon = await session();
  const page = await writer.newPage();
  page.on('request', request => {
    const category = s20PageWriteCategory(request, origin);
    if (category) writes.begin(request, category);
  });
  page.on('response', response => writes.response(response.request(), response.ok(), () => response.finished()));
  page.on('requestfinished', request => writes.complete(request));
  page.on('requestfailed', request => writes.failed(request));
  const uploadBodies: Array<Promise<{ name: string; hash: string }>> = [];
  const statuses: number[] = [];
  if (hosted) {
    let dispatched = 0;
    await page.route('**/api/terraqo/worklog/*/evidence', async route => {
      if (route.request().method() === 'POST' && ++dispatched === 2) {
        // Transport injection before dispatch: never claims a provider outage.
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Interrupción de transporte sintética.' }) });
      } else await route.continue();
    });
  }
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/terraqo/worklog') {
      creations.push(request.headers()['idempotency-key']);
      payload = request.postDataJSON();
    }
    if (/^\/api\/terraqo\/worklog\/[^/]+\/evidence$/.test(pathname)) {
      uploadBodies.push((async () => {
        const form = await new Response(new Uint8Array(request.postDataBuffer()!), { headers: { 'content-type': request.headers()['content-type'] } }).formData();
        const photos = form.getAll('photos'); assert.equal(photos.length, 1);
        const file = photos[0] as File; return { name: file.name, hash: digest(Buffer.from(await file.arrayBuffer())) };
      })());
    }
  });
  page.on('response', response => {
    if (response.request().method() === 'POST' && /^\/api\/terraqo\/worklog\/[^/]+\/evidence$/.test(new URL(response.url()).pathname)) statuses.push(response.status());
  });
  enter('partial-upload');
  assert.equal((await page.goto(origin + '/portal/bitacora', { timeout: 90000 }))?.status(), 200);
  const form = page.locator('#registrar-trabajo');
  await form.getByLabel(/Guardar un borrador/).check();
  await form.locator('[name=title]').fill(title);
  await form.locator('[name=summary]').fill('Se revisaron los niveles y se comprobó la cota del eje.');
  await form.locator('[name=workDate]').fill('2024-02-29');
  await form.locator('input[type=file][multiple]').setInputFiles(files.map(file => ({ name: file.name, mimeType: 'image/webp', buffer: file.bytes })));
  await form.getByRole('button', { name: 'Continuar', exact: true }).click();
  await form.locator('[name=outcome]').fill('La cota coincide con el plano de control.');
  await form.getByRole('button', { name: 'Revisar visibilidad', exact: true }).click();
  await expect(form.locator('[name=visibility]')).toHaveValue('PRIVATE');
  await form.getByRole('button', { name: 'Guardar en mi bitácora', exact: true }).click();
  const retry = form.getByRole('button', { name: 'Reintentar fotos pendientes', exact: true });
  await expect(retry).toBeEnabled();
  await expect(form).toContainText('Queda 1 evidencia pendiente.');
  assert.deepEqual(statuses, [200, 503]);
  const entry = await db.terraqoWorklogEntry.findFirstOrThrow({ where: { authorId: owner, title }, include: { media: true } });
  worklogId = entry.id;
  assert.equal(entry.visibility, 'PRIVATE'); assert.equal(entry.media.length, 1);
  assert.equal(entry.media[0].sha256, files[0].sourceHash);
  assert.equal(await usage(), Math.ceil(files[0].storedBytes.length / 1_000_000), 'Failed upload reservation must be refunded');
  const firstMedia = entry.media[0]; ownedKeys.add(firstMedia.storageKey);
  if (!hosted) {
    const partialStats = await statistics(); assert.equal(partialStats.successfulPuts, 1); assert.ok(partialStats.rejectedPuts > 0);
    const partialBlobs = await store.list(); assert.deepEqual(partialBlobs.blobs.map(blob => blob.key), [firstMedia.storageKey]);
  }
  await form.screenshot({ path: path.join(out, 'partial-375.png') });
  console.log(hosted ? 'PASS partial: real first upload, second request interrupted before dispatch, stable quota' : 'PASS partial: real HTTP 200/503, one media/blob, refunded failed reservation');

  if (!hosted) {
  const restart = await fetch(control + '/__s20/restart', { method: 'POST', headers: { 'X-S20-Control': process.env.S20_LOCAL_CONTROL_TOKEN! }, redirect: 'error' });
  assert.equal(restart.status, 200);
  }
  // The provider instance is restarted on disk before reload/retry, not mocked.
  assert.deepEqual(Buffer.from((await store.get(firstMedia.storageKey, { type: 'arrayBuffer' }))!), files[0].storedBytes);
  enter('reload-pending');
  await writes.settle();
  await page.reload();
  await expect(form.locator('[name=title]')).toHaveValue(title);
  await expect(form.locator('[name=workDate]')).toHaveValue('2024-02-29');
  await expect(form.locator('[name=outcome]')).toHaveValue('La cota coincide con el plano de control.');
  await expect(retry).toBeEnabled();
  enter('retry');
  await retry.click();
  await expect(form).toContainText('Bitacora registrada.');
  assert.equal(creations.length, 1); assert.ok(creations[0]);
  assert.deepEqual(statuses, [200, 503, 200]);
  assert.deepEqual(await Promise.all(uploadBodies), [files[0], files[1], files[1]].map(file => ({ name: file.name, hash: file.sourceHash })));
  assert.equal(await db.terraqoWorklogEntry.count({ where: { authorId: owner, id: { not: seed } } }), 1);
  assert.equal(await db.terraqoWorklogCreateOperation.count({ where: { actorId: owner, operationKey: creations[0], worklogId: entry.id } }), 1);
  enter('durability');
  const media = await db.terraqoWorklogMedia.findMany({ where: { worklogId: entry.id }, orderBy: { sortOrder: 'asc' } });
  assert.equal(media.length, 2); assert.equal(new Set(media.map(row => row.id)).size, 2);
  assert.deepEqual(media[0], firstMedia, 'Acknowledged media is unchanged');
  assert.deepEqual(media.map(row => row.sha256), files.map(file => file.sourceHash));
  const units = files.reduce((sum, file) => sum + Math.ceil(file.storedBytes.length / 1_000_000), 0);
  assert.equal(await usage(), units);
  for (const [index, row] of media.entries()) {
    ownedKeys.add(row.storageKey);
    const stored = await store.getWithMetadata(row.storageKey, { type: 'arrayBuffer' }); assert.ok(stored);
    assert.deepEqual(Buffer.from(stored.data), files[index].storedBytes);
    assert.equal(stored.metadata.worklogId, entry.id); assert.equal(stored.metadata.uploadedBy, owner);
    assert.equal(stored.metadata.sanitized, true); assert.equal(row.size, files[index].storedBytes.length);
    const url = '/api/terraqo/worklog/evidence/' + row.id;
    const download = await writer.request.get(url, options); assert.equal(download.status(), 200);
    assert.deepEqual(await download.body(), files[index].storedBytes);
    assert.equal((await other.request.get(url, options)).status(), 403);
    assert.equal((await anon.request.get(url, options)).status(), 401);
  }
  if (!hosted) assert.deepEqual((await store.list()).blobs.map(blob => blob.key).sort(), [...ownedKeys].sort());
  const beforeReplay = hosted ? undefined : await statistics();
  // Real exact-byte replay must return the existing media without PUT or quota.
  enter('replay');
  await writes.mutation(async () => {
    const replay = await writer.request.post(`/api/terraqo/worklog/${entry.id}/evidence`, { ...options,
      multipart: { photos: { name: files[1].name, mimeType: 'image/webp', buffer: files[1].bytes } } });
    assert.equal(replay.status(), 200); assert.equal((await replay.json()).data.media[0].id, media[1].id);
  }, 'api-replay');
  if (!hosted) { assert.deepEqual(await statistics(), beforeReplay); assert.equal(beforeReplay.successfulPuts, 2); assert.equal(beforeReplay.restarts, 1); }
  assert.equal(await usage(), units);
  assert.equal(await db.terraqoWorklogMedia.count({ where: { worklogId: entry.id } }), 2);
  enter('reload-complete');
  await writes.settle();
  await page.reload();
  await expect(form.locator('[name=title]')).toHaveValue(''); await expect(retry).toHaveCount(0);
  assert.equal(creations.length, 1); assert.equal(uploadBodies.length, 3);
  Object.assign(receipt, { passed: true, browser: 'Chromium 375px', worklogCreates: 1, browserUploads: statuses,
    sourceHashes: files.map(file => file.sourceHash), storedHashes: files.map(file => digest(file.storedBytes)),
    durableMedia: 2, quotaUnits: units, storage: beforeReplay, privateDenials: [401, 403], exactReplay: true });
  console.log('PASS reload/retry: one worklog, exact pending source, two durable sanitized blobs, stable quota, private access and idempotent replay');
} catch (error) {
  report(error, 'journey');
} finally {
  enter('close');
  try { await writes.settle(); } catch (error) { report(error, 'drain'); }
  let closed = !browser;
  try { await browser?.close(); closed = true; } catch (error) { report(error, 'close'); }
  try {
    enter('cleanup');
    assert.ok(closed, 'Browser closure unconfirmed; retain fixtures');
    if (hosted) {
      assert.ok(cleanupEligible, 'Fixture creation was never armed; cleanup is forbidden');
      assert.ok(creations.length <= 1, 'Unexpected create operation; do not broaden cleanup');
      await writes.cleanup(() => hosted.cleanup(db, { operationKey: creations[0], payload, worklogId, complete: receipt.passed === true,
        expectedMedia: files.map(file => ({ sourceSha256: file.sourceHash, storedSha256: digest(file.storedBytes),
          size: file.storedBytes.length, fileName: file.name, contentType: 'image/webp' })) as [S20ExpectedMedia, S20ExpectedMedia] }));
      receipt.dbCleanup = true;
      receipt.blobCleanup = 'operator-owned-pending';
    } else {
    await writes.cleanup(async () => {
    const rows = await db.terraqoWorklogMedia.findMany({ where: { worklog: { authorId: owner } } });
    for (const row of rows) ownedKeys.add(row.storageKey);
    // Discover orphan objects too; deletion remains constrained to metadata owned
    // by this unique user and its exact worklog IDs on the disposable provider.
    const worklogs = await db.terraqoWorklogEntry.findMany({ where: { authorId: owner }, select: { id: true } });
    for (const blob of (await store.list()).blobs) {
      const item = await store.getMetadata(blob.key); assert.ok(item);
      assert.equal(item.metadata.uploadedBy, owner);
      assert.ok(worklogs.some(row => row.id === item.metadata.worklogId)); ownedKeys.add(blob.key);
    }
    await db.$transaction(async tx => {
      await tx.terraqoWorklogCreateOperation.deleteMany({ where: { actorId: owner } });
      await tx.terraqoWorklogEntry.updateMany({ where: { authorId: owner }, data: { currentRevisionId: null } });
      await tx.terraqoWorklogEntry.deleteMany({ where: { authorId: owner } });
      await tx.terraqoUsageBucket.deleteMany({ where: { ownerKey: 'user:' + owner } });
      await tx.verificationToken.deleteMany({ where: { identifier: { in: ids.map(id => 'web-cv-session:' + id) } } });
      await tx.activityLog.deleteMany({ where: { actorId: { in: ids } } });
      await tx.user.deleteMany({ where: { id: { in: ids } } });
    });
    assert.equal(await db.user.count({ where: { id: { in: ids } } }), 0);
    assert.equal(await db.terraqoWorklogMedia.count(), 0);
    receipt.dbCleanup = true;
    for (const key of ownedKeys) { await store.delete(key); assert.equal(await store.getMetadata(key), null); }
    assert.deepEqual((await store.list()).blobs, []); receipt.blobCleanup = true;
    console.log('PASS owned row cleanup and independent exact-key storage absence');
    });
    }
  } catch (error) {
    report(error, 'cleanup');
  } finally {
    enter('disconnect');
    try { await db.$disconnect(); } catch (error) { report(error, 'disconnect'); }
    enter('receipt');
    Object.assign(receipt, { failures: failures.diagnostics(), writeBarrier: writes.diagnostics() });
    try { await writeFile(path.join(out, 'journey.json'), JSON.stringify(receipt, null, 2) + '\n'); }
    catch (error) { report(error, 'receipt'); }
  }
}
failures.throwIfAny();
return receipt;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('/test-s20-partial-upload-browser.ts'))
  verifyPartialUpload(process.argv[2] || '').catch(() => {
    console.error('S20 partial-upload failed; see fixed-category diagnostics and journey receipt'); process.exitCode = 1;
  });
