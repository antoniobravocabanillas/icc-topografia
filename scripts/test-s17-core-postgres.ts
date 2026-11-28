import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { seedS17Core } from "./lib/s17-core-fixture";
import { guardCoreGraph, cleanS17Core, assertCoreRows } from "./lib/s17-core-cleanup";
import { assertS17Guards } from "./lib/s17-partition-fixture";
import { assertWorkspaceAdministrationTestTarget } from "./lib/workspace-administration-test-target";
async function main() {
  assert.equal(assertWorkspaceAdministrationTestTarget(process.env, "http://127.0.0.1:3000"), "local");
  assert.equal(process.env.S17_PARTITION_TEST_SYNTHETIC, "confirmed");
  const db = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
  const batches: string[] = [], lockQueries: string[] = [], rowQueries: string[] = [];
  db.$on("query", event => {
    if (event.query.includes('AS "sourceId"')) batches.push(event.query);
    if (event.query.startsWith("LOCK TABLE")) lockQueries.push(event.query);
    if (event.query.includes('AS "coreOrdinal"')) rowQueries.push(event.query);
  });
  try {
    assert.deepEqual(await db.$queryRaw`SELECT current_database() AS db,current_user AS role,current_setting('data_directory') AS data`,
      [{ db: "postgres", role: "terraqo_s22_test", data: process.env.S17_PARTITION_TEST_DATA_DIRECTORY }]);
    const tables = await db.$queryRaw<Array<{ tablename: string }>>`SELECT tablename FROM pg_tables WHERE schemaname='icc' ORDER BY tablename`;
    const snapshot = () => db.$queryRawUnsafe(tables.map(({ tablename }) => {
      assert.match(tablename, /^[A-Za-z_][A-Za-z0-9_]*$/);
      return `SELECT '${tablename}' AS name,coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) AS rows FROM icc."${tablename}" t`;
    }).join(" UNION ALL "));
    const f = await seedS17Core(db, randomUUID()), foreign = await seedS17Core(db, randomUUID());
    for (const name of ["TerraqoConversation", "TerraqoCollaboration", "TerraqoCollaborationProposal", "TerraqoCollaborationAcceptance", "TerraqoCollaborationCertificate"])
      assert.deepEqual(await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM icc."${name}"`), [{ n: 0 }]);
    const before = await snapshot();
    await assert.rejects(seedS17Core(db, f.run));
    assert.deepEqual(await snapshot(), before);
    const rollback = new Error("rollback-only");
    batches.length = 0;
    await assert.rejects(db.$transaction(async tx => { await guardCoreGraph(tx, f, f.graph); throw rollback; },
      { isolationLevel: "Serializable", timeout: 45_000 }), e => e === rollback);
    assert.equal(batches.length, 1); assert.ok(batches[0].split("UNION ALL").length > 100);
    assert.equal(lockQueries.length, 1); assert.equal(rowQueries.length, 1);
    assert.equal((rowQueries[0].match(/FOR UPDATE/g) ?? []).length, Object.keys(f.graph).length);
    assert.equal((rowQueries[0].match(/AS MATERIALIZED/g) ?? []).length, Object.keys(f.graph).length);
    for (const id of Object.values(f.graph).flat()) assert.ok(!rowQueries[0].includes(id));
    console.log("PASS core single table-lock statement and materialized row-lock batch");
    assert.deepEqual(await snapshot(), before);
    console.log("PASS core fresh seed, no accepted provenance, collision rollback and one bilateral FK batch");
    const adversarial = async (name: string, create: () => Promise<unknown>, remove: () => Promise<unknown>) => {
      await create(); const saved = await snapshot();
      await assert.rejects(cleanS17Core(db, f, f.graph));
      assert.deepEqual(await snapshot(), saved, name + ": refused cleanup must be atomic");
      await remove(); console.log("PASS core rejects " + name);
    };
    await db.$executeRawUnsafe('CREATE TABLE icc."S17CoreUnknownLogical" ("referenceId" text)');
    await db.$executeRaw`INSERT INTO icc."S17CoreUnknownLogical" ("referenceId") VALUES (${f.photoId})`;
    const beforeUnknown = await snapshot();
    await assert.rejects(cleanS17Core(db, f, f.graph));
    assert.deepEqual(await snapshot(), beforeUnknown);
    assert.deepEqual(await db.$queryRaw`SELECT count(*)::int AS n FROM icc."S17CoreUnknownLogical"`, [{ n: 1 }]);
    await db.$executeRawUnsafe('DROP TABLE icc."S17CoreUnknownLogical"');
    console.log("PASS core rejects unknown catalog-discovered inverse logical dependent");
    let rowId = "";
    await adversarial("unknown cascade dependent", async () => { rowId = (await db.terraqoWorkspaceMember.create({ data: {
      workspaceId: f.workspace, userId: foreign.owner, role: "MEMBER" } })).id; },
      () => db.terraqoWorkspaceMember.delete({ where: { id: rowId } }));
    const member = await db.terraqoWorkspaceMember.findFirstOrThrow({ where: { workspaceId: f.workspace } });
    await adversarial("outbound external FK", () => db.terraqoWorkspaceMember.update({ where: { id: member.id }, data: { userId: foreign.owner } }),
      () => db.terraqoWorkspaceMember.update({ where: { id: member.id }, data: { userId: f.owner } }));
    const conversation = await db.terraqoConversation.create({ data: { workspaceId: foreign.workspace, createdById: foreign.owner } });
    await adversarial("inverse logical reference from unrelated conversation", async () => { rowId = (await db.terraqoConversationContext.create({ data: {
      conversationId: conversation.id, createdById: foreign.owner, kind: "EVALUATION", referenceId: f.graph.TerraqoWorkNeed[0] } })).id; },
      () => db.terraqoConversationContext.delete({ where: { id: rowId } }));
    await db.terraqoConversation.delete({ where: { id: conversation.id } });
    for (const ownerKey of [`user:${f.author}`, `workspace:${f.workspace}`])
      await adversarial("unreviewed usage", async () => { rowId = (await db.terraqoUsageBucket.create({ data: { ownerKey, period: "retained", metric: "unknown", used: 1 } })).id; },
        () => db.terraqoUsageBucket.delete({ where: { id: rowId } }));
    await adversarial("manifest identity drift", () => db.user.update({ where: { id: f.owner }, data: { email: "changed@example.invalid" } }),
      () => db.user.update({ where: { id: f.owner }, data: { email: f.owner + "@example.invalid" } }));
    // Inject a failure after child deletion/currentRevision clearing, then prove
    // the entire graph is restored by the real SERIALIZABLE cleanup transaction.
    await db.$executeRawUnsafe(`CREATE FUNCTION icc.s17_core_test_delete_refusal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'local rollback probe'; END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER s17_core_test_delete_refusal BEFORE DELETE ON icc."User" FOR EACH ROW EXECUTE FUNCTION icc.s17_core_test_delete_refusal()`);
    const beforeDeleteFailure = await snapshot();
    await assert.rejects(cleanS17Core(db, f, f.graph));
    assert.deepEqual(await snapshot(), beforeDeleteFailure);
    await db.$executeRawUnsafe('DROP TRIGGER s17_core_test_delete_refusal ON icc."User"');
    await db.$executeRawUnsafe('DROP FUNCTION icc.s17_core_test_delete_refusal()');
    console.log("PASS core late DELETE failure rolls back children and circular-reference updates");
    batches.length = 0;
    await cleanS17Core(db, f, f.graph);
    assert.equal(batches.length, 1);
    assert.equal(await db.user.count({ where: { id: { in: foreign.graph.User } } }), 3);
    await cleanS17Core(db, foreign, foreign.graph);
    rowQueries.length = 0;
    await assertCoreRows(db, f.graph, true);
    assert.equal(rowQueries.length, 1);
    assert.equal(rowQueries[0].split("UNION ALL").length, Object.keys(f.graph).length);
    console.log("PASS core one readback batch covers every manifest table");
    assert.deepEqual((await snapshot() as Array<{ rows: unknown[] }>).filter(r => r.rows.length), []);
    await assertS17Guards(db);
    console.log("PASS core independent empty readback; unrelated graph preserved; nine guards enabled");
  } finally { await db.$disconnect(); }
}
main().catch(error => { console.error("S17_CORE_POSTGRES_FAILED", { name: error?.name, code: error?.code,
  locations: error?.stack?.split("\n").filter((line: string) => /scripts/.test(line)).slice(0, 5) }); process.exitCode = 1; });
