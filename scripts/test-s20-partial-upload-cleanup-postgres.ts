import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { PrismaClient } from "@prisma/client";
import { cleanS20PartialUpload, type S20ExpectedMedia, type S20PartialUploadInput } from "./lib/s20-partial-upload-cleanup";
import { assertS17Guards } from "./lib/s17-partition-fixture";

async function main() {
  assert.equal(process.env.S20_CLEANUP_LOCAL, "synthetic-only");
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1"); assert.equal(url.username, "terraqo_s22_test");
  assert.equal(url.pathname, "/postgres"); assert.equal(url.searchParams.get("schema"), "icc");
  // This Node service test is already server-side. Replace only Next's import
  // poison marker, not authorization, persistence, reputation or cleanup logic.
  const require = createRequire(__filename), marker = require.resolve("server-only");
  require.cache[marker] = { id: marker, filename: marker, loaded: true, exports: {} } as NodeModule;
  // Load runtime services only after validating the generated local target.
  const { prisma: db } = await import("../lib/prisma");
  const { createProfessionalWorklog } = await import("../lib/terraqo/worklog");
  const { syncWorklogReputation } = await import("../lib/terraqo/builders");
  const { terraqoWorklogCreateSchema } = await import("../lib/validations/terraqo");
  const { sanitizeWorklogEvidenceImage } = await import("../lib/server/worklog-media-security");
  const observer = new PrismaClient({ datasourceUrl: url.toString() });
  const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const expected = await Promise.all(["nivelacion.webp", "replanteo.webp"].map(async fileName => {
    const bytes = await readFile("scripts/fixtures/public-archive/media/" + fileName);
    const clean = await sanitizeWorklogEvidenceImage({ bytes, claimedContentType: "image/webp", fileName });
    return { sourceSha256: digest(bytes), storedSha256: digest(clean.bytes), size: clean.bytes.length,
      fileName: clean.fileName, contentType: clean.contentType };
  })) as [S20ExpectedMedia, S20ExpectedMedia];
  async function fixture(count: 0 | 1 | 2, beforePost = false) {
    const run = randomUUID(), owner = "s20-upload-owner-" + run, peer = "s20-upload-peer-" + run;
    const f: S20PartialUploadInput = { run, owner, peer, seed: "s20-upload-seed-" + run,
      title: "Recuperación parcial sintética " + run, expectedMedia: expected, mode: count === 2 ? "complete" : "partial" };
    await db.$transaction(async tx => {
      for (const id of [owner, peer]) await tx.user.create({ data: { id, email: id + "@example.invalid", emailVerified: new Date(),
        terraqoProfessionalProfile: { create: { id } } } });
      await tx.terraqoWorklogEntry.create({ data: { id: f.seed, authorId: owner, professionalProfileId: owner,
        title: "Control sintético previo", summary: "Control privado para aislar la prueba de carga.", visibility: "PRIVATE" } });
    });
    // Real create service used by POST /api/terraqo/worklog, including revision
    // metadata, operation fingerprint and best-effort reputation. No HTTP claim.
    if (!beforePost) {
      f.operationKey = randomUUID();
      f.payload = { title: f.title, summary: "Se revisaron los niveles y se comprobó la cota del eje.",
        outcome: "La cota coincide con el plano de control.", workDate: "2024-02-29", visibility: "PRIVATE" };
      const worklog = await createProfessionalWorklog({ userId: owner, operationKey: f.operationKey,
        payload: terraqoWorklogCreateSchema.parse(f.payload) });
      f.worklogId = worklog.id;
      // Synthetic media finalization only: exact sanitized descriptors and quota,
      // no storage provider. Parent separately exercises real HTTP and storage.
      for (const [i, item] of expected.slice(0, count).entries())
        await db.terraqoWorklogMedia.create({ data: { worklogId: worklog.id, storageKey: `worklog-evidence/${worklog.id}/${randomUUID()}-${item.fileName}`,
          fileName: item.fileName, contentType: item.contentType, sha256: item.sourceSha256, size: item.size, sortOrder: i } });
      if (count) await db.terraqoUsageBucket.create({ data: { ownerKey: "user:" + owner, period: "retained", metric: "storage-mb",
        used: expected.slice(0, count).reduce((n, m) => n + Math.ceil(m.size / 1_000_000), 0) } });
      await syncWorklogReputation(worklog.id);
    }
    for (const id of [owner, peer]) await db.verificationToken.create({ data: { identifier: "web-cv-session:" + id,
      token: digest(Buffer.from(randomUUID())), expires: new Date(Date.now() + 3600000) } });
    return f;
  }
  async function unchanged(f: S20PartialUploadInput, action: () => Promise<unknown>) {
    const before = await db.user.findMany({ where: { id: { in: [f.owner, f.peer] } } });
    await assert.rejects(action);
    assert.deepEqual(await db.user.findMany({ where: { id: { in: [f.owner, f.peer] } } }), before);
    assert.ok(await db.terraqoWorklogEntry.findUnique({ where: { id: f.seed } }));
  }
  async function clean(f: S20PartialUploadInput) {
    const count = f.worklogId ? await db.terraqoWorklogMedia.count({ where: { worklogId: f.worklogId } }) : 0;
    const result = await cleanS20PartialUpload(db, f, { observer, commit: true });
    assert.equal(result.status, "deleted");
    if (result.status !== "deleted") throw new Error("Missing receipt");
    assert.equal(result.commitAcknowledged, true);
    assert.equal(result.media.length, count);
    return result;
  }
  try {
    await assertS17Guards(db);
    const pre = await fixture(0, true);
    await unchanged(pre, () => cleanS20PartialUpload(db, { ...pre, operationKey: randomUUID() }, { observer, commit: true }));
    assert.equal((await cleanS20PartialUpload(db, pre, { observer })).status, "rehearsed");
    assert.equal(await observer.user.count({ where: { id: { in: [pre.owner, pre.peer] } } }), 2, "Rollback preserves seed");
    await clean(pre);
    await clean(pre); // already absent pre-POST fixture: no adoption and no Blob receipt
    console.log("PASS pre-POST failure: no invented key/payload; rollback then exact seed cleanup");

    const noUpload = await fixture(0);
    await clean(noUpload);
    console.log("PASS create succeeded before first upload; zero media and bounded actual reputation");

    const partial = await fixture(1);
    await unchanged(partial, () => cleanS20PartialUpload(db, { ...partial, operationKey: undefined, payload: undefined, worklogId: undefined }, { observer, commit: true }));
    await unchanged(partial, () => cleanS20PartialUpload(db, { ...partial, operationKey: randomUUID() }, { observer, commit: true }));
    await unchanged(partial, () => cleanS20PartialUpload(db, { ...partial, payload: { ...(partial.payload as object), summary: "A different request payload must never be adopted." } }, { observer, commit: true }));
    const ackLost = await cleanS20PartialUpload(db, { ...partial, worklogId: undefined }, { observer, commit: true });
    assert.equal(ackLost.status, "deleted");
    if (ackLost.status === "deleted") { assert.equal(ackLost.media.length, 1); assert.equal(ackLost.media[0].sourceSha256, expected[0].sourceSha256); }
    console.log("PASS lost create/media ACK reconciles exact operation and first sanitized media; mismatches refuse");

    const complete = await fixture(2);
    const originalMedia = await db.terraqoWorklogMedia.findMany({ where: { worklogId: complete.worklogId } });
    for (const [column, value] of [["referenceId", complete.worklogId!], ["entityId", complete.owner],
      ["accessReferenceId", complete.seed], ["ownerKey", "user:" + complete.owner], ["storageKey", originalMedia[0].storageKey], ["userId", complete.peer]]) {
      assert.match(column, /^[A-Za-z]+$/);
      await db.$executeRawUnsafe(`INSERT INTO icc."S20CleanupForeign" (id,"${column}") VALUES ($1,$2)`, "foreign", value);
      await unchanged(complete, () => cleanS20PartialUpload(db, complete, { observer, commit: true }));
      assert.equal(await db.$executeRawUnsafe('DELETE FROM icc."S20CleanupForeign" WHERE id=$1', "foreign"), 1);
    }
    await db.$executeRawUnsafe('INSERT INTO icc."S20CleanupForeign" (id) VALUES ($1)', "unrelated");
    const extra = await db.terraqoWorklogEntry.create({ data: { authorId: complete.owner, professionalProfileId: complete.owner,
      title: "Unknown root", summary: "Must not be adopted even when authored by fixture user." } });
    await unchanged(complete, () => cleanS20PartialUpload(db, complete, { observer, commit: true }));
    await db.terraqoWorklogEntry.delete({ where: { id: extra.id } });
    await db.terraqoUsageBucket.updateMany({ where: { ownerKey: "user:" + complete.owner }, data: { used: { increment: 1 } } });
    await unchanged(complete, () => cleanS20PartialUpload(db, complete, { observer, commit: true }));
    await db.terraqoUsageBucket.updateMany({ where: { ownerKey: "user:" + complete.owner }, data: { used: { decrement: 1 } } });
    await db.terraqoBuilderAccount.update({ where: { userId: complete.owner }, data: { lifetimeEarned: 1 } });
    await unchanged(complete, () => cleanS20PartialUpload(db, complete, { observer, commit: true }));
    await db.terraqoBuilderAccount.update({ where: { userId: complete.owner }, data: { lifetimeEarned: 0 } });
    const result = await clean(complete);
    assert.deepEqual(result.media.map(m => m.storageKey).sort(), originalMedia.map(m => m.storageKey).sort());
    assert.deepEqual(result.media.map(m => m.storedSha256), expected.map(m => m.storedSha256));
    assert.deepEqual(await db.$queryRawUnsafe('SELECT id FROM icc."S20CleanupForeign"'), [{ id: "unrelated" }]);
    await db.$executeRawUnsafe('DELETE FROM icc."S20CleanupForeign" WHERE id=$1', "unrelated");
    console.log("PASS all five logical references + real FK blocker; unknown root/quota/earned points reject; unrelated row preserved");

    const drift = await fixture(1);
    const savedSeed = await db.terraqoWorklogEntry.findUniqueOrThrow({ where: { id: drift.seed } });
    let reads = 0;
    const driftObserver = new Proxy(observer, { get(target, key) {
      if (key === "$transaction") return async (...args: Parameters<typeof observer.$transaction>) => {
        const value = await Reflect.apply(target.$transaction, target, args);
        if (++reads === 2) await db.terraqoWorklogEntry.update({ where: { id: drift.seed }, data: { outcome: "Concurrent unreviewed edit" } });
        return value;
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    await unchanged(drift, () => cleanS20PartialUpload(db, drift, { observer: driftObserver, commit: true }));
    assert.equal((await db.terraqoWorklogEntry.findUniqueOrThrow({ where: { id: drift.seed } })).outcome, "Concurrent unreviewed edit");
    await db.terraqoWorklogEntry.update({ where: { id: drift.seed }, data: { outcome: savedSeed.outcome } });
    await clean(drift);
    console.log("PASS full-row fingerprint refuses mutation after rehearsal, even a field outside semantic validation");

    const failedCommit = await fixture(1);
    let attempts = 0;
    const failedClient = new Proxy(db, { get(target, key) {
      if (key === "$transaction") return async (...args: Parameters<typeof db.$transaction>) => {
        if (++attempts === 3) throw new Error("Synthetic pre-COMMIT transport failure");
        return Reflect.apply(target.$transaction, target, args);
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    await unchanged(failedCommit, () => cleanS20PartialUpload(failedClient, failedCommit, { observer, commit: true }));
    assert.equal(attempts, 3);
    await clean(failedCommit);
    console.log("PASS failed delete plus nonempty readback returns no Blob receipt and does not replay");

    // Only the transport acknowledgement is simulated. PostgreSQL COMMIT, rollback,
    // row locks, catalogs, deletion and the independent observer all remain real.
    const lostCommit = await fixture(2);
    let calls = 0;
    const proxy = new Proxy(db, { get(target, key) {
      if (key === "$transaction") return async (...args: Parameters<typeof db.$transaction>) => {
        calls++;
        const value = await Reflect.apply(target.$transaction, target, args);
        if (calls === 3) throw new Error("Synthetic lost COMMIT acknowledgement");
        return value;
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const reconciled = await cleanS20PartialUpload(proxy, lostCommit, { observer, commit: true });
    assert.equal(reconciled.status, "deleted"); assert.equal(calls, 3, "No delete replay");
    if (reconciled.status === "deleted") { assert.equal(reconciled.commitAcknowledged, false); assert.equal(reconciled.media.length, 2); }
    console.log("PASS simulated lost COMMIT ACK with real independent SQL absence; no replay");
    await assertS17Guards(observer);
    assert.equal(await observer.user.count(), 0);
    console.log("PASS real create metadata, initial revision, Builders projections, exact two Blob descriptors and preserved installed guards");
  } finally { await observer.$disconnect(); await db.$disconnect(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
