import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { getStore } from "@netlify/blobs";
import { verifyWorklogDraftConflict } from "./verify-worklog-draft-conflict";
import { assertWorkspaceAdministrationTestTarget } from "./lib/workspace-administration-test-target";
import { assertBilateralPartitionFKs } from "./lib/s17-partition-cleanup";

export async function verifyS20DraftsStaging() {
  const origin = "https://terraqo-platform-staging.netlify.app";
  assert.equal(assertWorkspaceAdministrationTestTarget(process.env, origin), "staging");
  assert.equal(process.env.NETLIFY, "true");
  const target = process.env.S20_DRAFT_DIAGNOSTIC_TARGET || "";
  assert.match(target, /^[a-f0-9]{40}\/[a-f0-9]{24}$/);
  const run = process.env.S20_DRAFT_RUN || "";
  assert.match(run, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(process.env.S20_DRAFT_CONFIRM, "synthetic-drafts/" + run);
  for (const [key, value] of Object.entries(process.env))
    if (/^S\d+_.*(?:GATE|DIAGNOSTIC_TARGET|RECOVERY)$/.test(key) && key !== "S20_DRAFT_DIAGNOSTIC_TARGET")
      assert.ok(value === "off", "Conflicting staging mode");
  const [commit, deployId] = target.split("/");
  async function marker() {
    const response = await fetch(origin + "/__terraqo_s22_candidate.json", { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { kind: "workspace-administration", siteId: process.env.SITE_ID, commit, deployId });
  }
  await marker();
  const ids = ["draft-owner-" + run, "draft-peer-" + run];
  const key = createHash("sha256").update(ids[0]).digest("hex");
  const store = getStore({ name: "terraqo-private-worklog-drafts", consistency: "strong" });
  const db = new PrismaClient();
  try {
    assert.equal(await db.user.count({ where: { id: { in: ids } } }), 0);
    assert.equal(await db.terraqoProfessionalProfile.count({ where: { id: { in: ids } } }), 0);
    assert.equal(await store.getMetadata(key), null);
  } finally { await db.$disconnect(); }
  // Emitted before any write; exact run is also frozen by the operator before build.
  console.log(JSON.stringify({ gate: "s20-drafts", phase: "intent", run, commit, deployId, key }));
  let cleaned = false;
  await verifyWorklogDraftConflict(origin, { run, cleanup: async (client, owned) => {
    assert.ok(owned.every(id => ids.includes(id)));
    await client.$transaction(async tx => {
      const users = await tx.user.findMany({ where: { id: { in: ids } } });
      assert.equal(users.length, owned.length);
      for (const user of users) assert.equal(user.email, user.id + "@example.invalid");
      await tx.$queryRaw`SELECT id FROM icc."User" WHERE id=ANY(${ids}::text[]) FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM icc."TerraqoProfessionalProfile" WHERE id=ANY(${ids}::text[]) FOR UPDATE`;
      const profiles = await tx.terraqoProfessionalProfile.findMany({ where: { id: { in: ids } } });
      assert.ok(profiles.every(p => p.id === p.userId && owned.includes(p.id)));
      await assertBilateralPartitionFKs(tx, { User: owned, TerraqoProfessionalProfile: profiles.map(p => p.id) });
      assert.equal(await tx.activityLog.count({ where: { OR: [{ actorId: { in: ids } }, { entityId: { in: ids } }] } }), 0);
      assert.equal(await tx.terraqoUsageBucket.count({ where: { ownerKey: { in: ids.map(id => "user:" + id) } } }), 0);
      assert.equal(await tx.terraqoConversationContext.count({ where: { referenceId: { in: ids } } }), 0);
      await tx.verificationToken.deleteMany({ where: { identifier: { in: ids.map(id => "web-cv-session:" + id) } } });
      await tx.terraqoProfessionalProfile.deleteMany({ where: { id: { in: owned } } });
      await tx.user.deleteMany({ where: { id: { in: owned } } });
    }, { isolationLevel: "Serializable", timeout: 60000 });
    const observer = new PrismaClient();
    try {
      assert.equal(await observer.user.count({ where: { id: { in: ids } } }), 0);
      assert.equal(await observer.terraqoProfessionalProfile.count({ where: { id: { in: ids } } }), 0);
      assert.equal(await observer.verificationToken.count({ where: { identifier: { in: ids.map(id => "web-cv-session:" + id) } } }), 0);
    } finally { await observer.$disconnect(); }
    // The browser is closed and owned accounts are absent before blob removal.
    const tombstone = await store.get(key, { type: "json" });
    if (tombstone !== null) {
      assert.deepEqual(Object.keys(tombstone), ["revision"]);
      assert.match(tombstone.revision, /^[a-f0-9]{64}$/);
      await store.delete(key);
    }
    assert.equal(await store.getMetadata(key), null);
    cleaned = true;
  } });
  assert.ok(cleaned); await marker();
  console.log(JSON.stringify({ gate: "s20-drafts", passed: true, run, commit, deployId, cleanup: "independent-readback-and-blob-absence" }));
}
