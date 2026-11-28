import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { assertS17Guards, seedS17Partition, cleanS17Partition } from "./lib/s17-partition-fixture";
import { guardPartitionGraph } from "./lib/s17-partition-cleanup";
import { assertWorkspaceAdministrationTestTarget } from "./lib/workspace-administration-test-target";

async function main() {
  assert.equal(assertWorkspaceAdministrationTestTarget(process.env, "http://127.0.0.1:3000"), "local");
  assert.equal(process.env.S17_PARTITION_TEST_SYNTHETIC, "confirmed");
  const db = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  const fkQueries: string[] = [];
  db.$on("query", event => {
    if (event.query.includes('AS "sourceId"') && event.query.includes('AS "targetId"')) fkQueries.push(event.query);
  });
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
      const edgeCount = async (tx: Prisma.TransactionClient) => {
        const names = Object.keys(f.graph).filter(name => f.graph[name].length);
        const [row] = await tx.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count
          FROM pg_constraint c JOIN pg_class s ON s.oid=c.conrelid JOIN pg_namespace sn ON sn.oid=s.relnamespace
          JOIN pg_class t ON t.oid=c.confrelid JOIN pg_namespace tn ON tn.oid=t.relnamespace
          WHERE c.contype='f' AND ((sn.nspname='icc' AND s.relname=ANY(${names}::text[]))
            OR (tn.nspname='icc' AND t.relname=ANY(${names}::text[])))`;
        return row.count;
      };
      const expectedEdges = await edgeCount(db);
      const assertSingleBatch = (edges = expectedEdges) => {
        assert.ok(edges > 100, "Use the full schema, not a small mock FK catalog");
        assert.equal(fkQueries.length, 1, "All bilateral FK checks must use one database call");
        const [query] = fkQueries;
        assert.equal(query.split("\nUNION ALL\n").length, edges, "Every relevant constraint must be scanned");
        assert.equal([...query.matchAll(/AS "edgeOrdinal"/g)].length, edges);
        assert.deepEqual([...query.matchAll(/SELECT (\d+)::int AS "edgeOrdinal"/g)].map(match => Number(match[1])),
          Array.from({ length: edges }, (_, i) => i), "Each result must retain its precise edge identity");
        assert.equal(new Set([...query.matchAll(/\$(\d+)::text\[\]/g)].map(match => match[1])).size, edges * 2,
          "Each edge must bind separate source and target arrays");
        for (const id of Object.values(f.graph).flat()) assert.ok(!query.includes(id), "Owned IDs must not be interpolated");
      };
      const beforeCollision = await snapshot();
      await assert.rejects(seedS17Partition(db, f.run, partition));
      assert.deepEqual(await snapshot(), beforeCollision, "Collision must not adopt or mutate the existing graph");
      const adversarial = async (label: string, create: () => Promise<unknown>, remove: () => Promise<unknown>, fkRefusal = false) => {
        await create();
        const before = await snapshot();
        fkQueries.length = 0;
        await assert.rejects(cleanS17Partition(db, f), (error: unknown) => {
          assert.ok(error instanceof AggregateError);
          if (fkRefusal) assert.ok(error.errors.some(cause => cause instanceof Error &&
            cause.message === "External FK/dependent row; cleanup refused"), "Refuse the FK edge before any DELETE");
          return true;
        });
        if (fkRefusal) assertSingleBatch();
        assert.deepEqual(await snapshot(), before, label + ": cleanup must roll back every mutation");
        await remove(); console.log("PASS S17 cleanup rejects " + label);
      };
      const outsider = randomUUID();
      await db.user.create({ data: { id: outsider, email: `${outsider}@example.invalid` } });
      let memberId = "";
      await adversarial("external cascade child", async () => { memberId = (await db.terraqoWorkspaceMember.create({ data: {
        workspaceId: f.workspace, userId: outsider, role: "MEMBER" } })).id; },
        () => db.terraqoWorkspaceMember.delete({ where: { id: memberId } }), true);
      const ownedMember = await db.terraqoWorkspaceMember.findFirstOrThrow({ where: { workspaceId: f.workspace, userId: f.owner } });
      await adversarial("outbound FK from owned row to external identity",
        () => db.terraqoWorkspaceMember.update({ where: { id: ownedMember.id }, data: { userId: outsider } }),
        () => db.terraqoWorkspaceMember.update({ where: { id: ownedMember.id }, data: { userId: f.owner } }), true);
      // Local-only transactional DDL probes catalog quoting, schema ownership and
      // MATCH SIMPLE: a partial NULL composite key must not create a false edge.
      const beforeComposite = await snapshot();
      const rollbackProbe = new Error("Rollback composite FK probe");
      await assert.rejects(db.$transaction(async tx => {
        await tx.$executeRawUnsafe('CREATE SCHEMA "s17""fk"');
        await tx.$executeRawUnsafe(`CREATE TABLE "s17""fk"."User" (
          id text PRIMARY KEY, "workspace""Id" text, "user""Id" text,
          FOREIGN KEY ("workspace""Id", "user""Id") REFERENCES icc."TerraqoWorkspaceMember" ("workspaceId", "userId") ON DELETE CASCADE)`);
        // Reuse an owned User ID in a foreign schema: name/id coincidence is not ownership.
        await tx.$executeRaw`INSERT INTO "s17""fk"."User" (id, "workspace""Id") VALUES (${f.owner}, ${f.workspace})`;
        const compositeEdges = await edgeCount(tx);
        assert.equal(compositeEdges, expectedEdges + 1);
        fkQueries.length = 0;
        await guardPartitionGraph(tx, f);
        assertSingleBatch(compositeEdges);
        assert.match(fkQueries[0], /s\."workspace""Id"=t\."workspaceId" AND s\."user""Id"=t\."userId"/);
        await tx.$executeRaw`UPDATE "s17""fk"."User" SET "user""Id"=${f.owner} WHERE id=${f.owner}`;
        fkQueries.length = 0;
        await assert.rejects(guardPartitionGraph(tx, f), { message: "External FK/dependent row; cleanup refused" });
        assertSingleBatch(compositeEdges);
        throw rollbackProbe;
      }, { isolationLevel: "Serializable", timeout: 45_000 }), error => error === rollbackProbe);
      assert.deepEqual(await snapshot(), beforeComposite, "Composite probe must roll back without changing the fixture");
      assert.deepEqual(await db.$queryRaw`SELECT nspname FROM pg_namespace WHERE nspname='s17"fk'`, []);
      console.log(`PASS S17 ${partition}: composite FK, quoted schema/columns, partial NULL and cross-schema ownership; ${expectedEdges} edges in one call`);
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
      fkQueries.length = 0;
      await cleanS17Partition(db, f);
      assertSingleBatch();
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
