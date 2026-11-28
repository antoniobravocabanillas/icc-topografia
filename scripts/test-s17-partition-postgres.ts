import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { assertS17Guards, seedS17Partition, cleanS17Partition } from "./lib/s17-partition-fixture";
import { assertWorkspaceAdministrationTestTarget } from "./lib/workspace-administration-test-target";

async function main() {
  assert.equal(assertWorkspaceAdministrationTestTarget(process.env, "http://127.0.0.1:3000"), "local");
  assert.equal(process.env.S17_PARTITION_TEST_SYNTHETIC, "confirmed");
  const db = new PrismaClient();
  try {
    assert.deepEqual(await db.$queryRaw`SELECT current_database() AS db, current_user AS role,
      current_setting('data_directory') AS data, current_setting('listen_addresses') AS listeners`, [{
      db: "postgres", role: "terraqo_s22_test", data: process.env.S17_PARTITION_TEST_DATA_DIRECTORY, listeners: "127.0.0.1" }]);
    await assertS17Guards(db);
    const tables = await db.$queryRaw<Array<{ tablename: string }>>`SELECT tablename FROM pg_tables WHERE schemaname='icc' ORDER BY tablename`;
    const snapshot = () => db.$queryRawUnsafe(tables.map(({ tablename }) => {
      assert.match(tablename, /^[A-Za-z_][A-Za-z0-9_]*$/);
      return `SELECT '${tablename}' AS name,coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) AS rows FROM icc."${tablename}" t`;
    }).join(" UNION ALL "));
    for (const partition of ["disclosure", "cancellation"] as const) {
      const f = await seedS17Partition(db, randomUUID(), partition);
      const beforeCollision = await snapshot();
      await assert.rejects(seedS17Partition(db, f.run, partition));
      assert.deepEqual(await snapshot(), beforeCollision, "Collision must not adopt or mutate the existing graph");
      const adversarial = async (label: string, create: () => Promise<unknown>, remove: () => Promise<unknown>) => {
        await create();
        const before = await snapshot();
        await assert.rejects(cleanS17Partition(db, f));
        assert.deepEqual(await snapshot(), before, label + ": cleanup must roll back every mutation");
        await remove(); console.log("PASS S17 cleanup rejects " + label);
      };
      const outsider = randomUUID();
      await db.user.create({ data: { id: outsider, email: `${outsider}@example.invalid` } });
      let memberId = "";
      await adversarial("external cascade child", async () => { memberId = (await db.terraqoWorkspaceMember.create({ data: {
        workspaceId: f.workspace, userId: outsider, role: "MEMBER" } })).id; },
        () => db.terraqoWorkspaceMember.delete({ where: { id: memberId } }));
      let activityId = "";
      await adversarial("foreign activity by owned actor", async () => { activityId = (await db.activityLog.create({ data: {
        actorId: f.owner, terraqoWorkspaceId: f.workspace, entityType: "Customer", entityId: outsider, title: "Foreign", action: "CREATED" } })).id; },
        () => db.activityLog.delete({ where: { id: activityId } }));
      for (const ownerKey of [`user:${f.owner}`, `workspace:${f.workspace}`]) {
        let id = "";
        await adversarial("logical usage " + ownerKey.split(":")[0], async () => { id = (await db.terraqoUsageBucket.create({ data: {
          ownerKey, metric: "foreign", period: "retained", used: 1 } })).id; }, () => db.terraqoUsageBucket.delete({ where: { id } }));
      }
      let contextId = "";
      await adversarial("logical context", async () => { contextId = (await db.terraqoConversationContext.create({ data: {
        conversationId: f.collaboration.conversationId, kind: "PROPOSAL", referenceId: f.proposal.id, createdById: f.owner,
      } })).id; }, () => db.terraqoConversationContext.delete({ where: { id: contextId } }));
      await cleanS17Partition(db, f);
      assert.equal(await db.user.count({ where: { id: outsider } }), 1, "Unrelated identity must survive");
      await db.user.delete({ where: { id: outsider } });
      console.log("PASS S17 " + partition + ": valid seeded provenance; collision rollback; exact guarded cleanup/readback");
    }
    assert.deepEqual((await snapshot() as Array<{ rows: unknown[] }>).filter(row => row.rows.length), []);
    await assertS17Guards(db);
  } finally { await db.$disconnect(); }
}
main().catch(error => {
  console.error("S17 partition postgres failure", { name: error?.name, code: error?.code,
    locations: error?.stack?.split("\n").filter((line: string) => /scripts/.test(line)).slice(0, 4) });
  process.exitCode = 1;
});
