import assert from "node:assert/strict";
import type { Prisma } from "@prisma/client";
import type { S17PartitionFixture } from "./s17-partition-fixture";
type Tx = Prisma.TransactionClient;
export type PartitionGraph = Record<string, string[]>;
const ident = (value: string) => '"' + value.replaceAll('"', '""') + '"';
const table = (name: string) => `icc.${ident(name)}`;

export async function guardPartitionGraph(tx: Tx, f: S17PartitionFixture) {
  const graph: PartitionGraph = structuredClone(f.graph);
  await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '3s'");
  await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '30s'");
  // Logical references lack FK locks. Stabilize only these four tables during teardown.
  for (const name of ["ActivityLog", "TerraqoConversationContext", "TerraqoUsageBucket", "VerificationToken"])
    await tx.$executeRawUnsafe(`LOCK TABLE ${table(name)} IN SHARE ROW EXCLUSIVE MODE`);
  for (const name of Object.keys(graph).sort()) {
    const found = await tx.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM ${table(name)} WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE`, graph[name]);
    assert.deepEqual(found.map(row => row.id), [...graph[name]].sort(), "Owned seed graph changed");
  }
  for (const [id, ownerUserId] of [[f.workspace, f.owner], [f.otherWorkspace, f.otherOwner]]) {
    const row = await tx.terraqoWorkspace.findUniqueOrThrow({ where: { id } });
    assert.equal(row.slug, id); assert.equal(row.ownerUserId, ownerUserId);
  }
  for (const id of [f.owner, f.author, f.otherOwner]) {
    const row = await tx.user.findUniqueOrThrow({ where: { id } });
    assert.equal(row.email, id + "@example.invalid");
  }
  const disclosures = f.certificateId ? await tx.terraqoCertificateDisclosure.findMany({ where: {
    certificateId: f.certificateId, createdById: f.author } }) : [];
  assert.ok(disclosures.length <= 5, "Unexpected disclosure graph");
  for (const row of disclosures) assert.ok(row.recipientUserId === null || row.recipientUserId === f.otherOwner);
  graph.TerraqoCertificateDisclosure = disclosures.map(row => row.id);
  const events = await tx.terraqoCertificateDisclosureEvent.findMany({ where: { disclosureId: { in: graph.TerraqoCertificateDisclosure } } });
  for (const row of events) {
    assert.equal(row.actorId, row.party === "WORKSPACE" ? f.owner : f.author);
    if (row.action === "CREATE") assert.equal(row.actorId, f.author);
  }
  // Five CREATE events plus dual approvals and the two revocations; the race may omit one approval.
  assert.ok(events.length <= 17);
  for (const disclosure of disclosures) {
    const history = events.filter(row => row.disclosureId === disclosure.id);
    assert.equal(history.filter(row => row.action === "CREATE").length, 1);
    for (const party of ["WORKSPACE", "PROFESSIONAL"])
      assert.ok(history.filter(row => row.party === party && row.action === "APPROVE").length <= 1);
    assert.ok(history.filter(row => row.action === "REVOKE").length <= 1);
  }
  graph.TerraqoCertificateDisclosureEvent = events.map(row => row.id);
  const logs = await tx.activityLog.findMany({ where: { OR: [{ actorId: { in: graph.User } },
    { terraqoWorkspaceId: { in: graph.TerraqoWorkspace } }, { entityId: { in: Object.values(graph).flat() } }] } });
  assert.ok(logs.length <= (f.certificateId ? 0 : 1), "Unexpected activity graph");
  for (const row of logs) {
    assert.equal(row.actorId, f.owner); assert.equal(row.terraqoWorkspaceId, f.workspace);
    assert.equal(row.entityId, f.collaboration.id); assert.equal(row.entityType, "TerraqoCollaboration");
    assert.equal(row.action, "STATUS_CHANGED"); assert.ok(row.id.startsWith("collaboration-cancel:v1:"));
  }
  graph.ActivityLog = logs.map(row => row.id);
  // Lock every newly discovered dependent too, before scanning all inbound AND outbound FKs.
  for (const name of ["TerraqoCertificateDisclosure", "TerraqoCertificateDisclosureEvent", "ActivityLog"])
    await tx.$queryRawUnsafe(`SELECT id FROM ${table(name)} WHERE id=ANY($1::text[]) FOR UPDATE`, graph[name]);
  await assertBilateralPartitionFKs(tx, graph);
  await assertPartitionLogicalReferences(tx, f, graph);
  const tokens = await tx.verificationToken.findMany({ where: { identifier: { in: graph.User.map(id => `web-cv-session:${id}`) } } });
  assert.ok(tokens.length <= 1); // Only the seeded professional profile can issue one real sign-in grant.
  for (const token of tokens) assert.equal(token.identifier, `web-cv-session:${f.author}`);
  return { graph, tokens };
}

export async function assertPartitionLogicalReferences(tx: Tx, f: S17PartitionFixture, graph: PartitionGraph) {
  const allIds = Object.values(graph).flat();
  assert.equal(await tx.terraqoConversationContext.count({ where: { referenceId: { in: allIds } } }), 0,
    "Unexpected logical context reference");
  assert.equal(await tx.terraqoUsageBucket.count({ where: { ownerKey: { in: [f.owner, f.author, f.otherOwner].map(id => `user:${id}`)
    .concat([f.workspace, f.otherWorkspace].map(id => `workspace:${id}`)) } } }), 0, "Unreviewed usage; never erase it");
}

export async function deletePartitionGraph(tx: Tx, graph: PartitionGraph) {
  const order = ["TerraqoCertificateDisclosureEvent", "TerraqoCertificateDisclosure", "TerraqoCollaborationCertificate",
    "TerraqoClosureRevision", "TerraqoCollaborationClosure", "TerraqoCollaborationAcceptance", "TerraqoCollaborationProposal",
    "TerraqoCollaboration", "TerraqoConversationParticipant", "TerraqoConversation", "ActivityLog",
    "TerraqoProfessionalProfile", "TerraqoWorkspaceModule", "TerraqoWorkspaceMember", "TerraqoWorkspace", "User"];
  for (const name of order) {
    if (name === "TerraqoClosureRevision") await tx.terraqoCollaborationClosure.updateMany({
      where: { id: { in: graph.TerraqoCollaborationClosure ?? [] } }, data: { currentRevisionId: null } });
    if (graph[name]?.length) await tx.$executeRawUnsafe(`DELETE FROM ${table(name)} WHERE id=ANY($1::text[])`, graph[name]);
  }
}

/** Shared catalog-driven check: one parameterized batch, both directions, no ownership inference. */
export async function assertBilateralPartitionFKs(tx: Tx, graph: PartitionGraph) {
  const edges = await tx.$queryRaw<Array<{ sourceSchema: string; source: string; targetSchema: string; target: string; columns: { source: string; target: string }[] }>>`
    SELECT sn.nspname AS "sourceSchema", s.relname AS source, tn.nspname AS "targetSchema", t.relname AS target,
      json_agg(json_build_object('source',sa.attname,'target',ta.attname) ORDER BY k.ord) AS columns
    FROM pg_constraint c JOIN pg_class s ON s.oid=c.conrelid JOIN pg_namespace sn ON sn.oid=s.relnamespace
    JOIN pg_class t ON t.oid=c.confrelid JOIN pg_namespace tn ON tn.oid=t.relnamespace
    CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY k(sk,tk,ord)
    JOIN pg_attribute sa ON sa.attrelid=s.oid AND sa.attnum=k.sk
    JOIN pg_attribute ta ON ta.attrelid=t.oid AND ta.attnum=k.tk
    WHERE c.contype='f' AND (sn.nspname='icc' OR tn.nspname='icc')
    GROUP BY c.oid,sn.nspname,s.relname,tn.nspname,t.relname`;
  const checks = edges.flatMap(edge => {
    const sourceIds = edge.sourceSchema === "icc" ? graph[edge.source] : undefined;
    const targetIds = edge.targetSchema === "icc" ? graph[edge.target] : undefined;
    return sourceIds?.length || targetIds?.length ? [{ edge, sourceIds, targetIds }] : [];
  });
  // Keep both directions and every composite-key column in the same locked snapshot.
  // One round trip avoids spending the transaction budget on one request per FK.
  const parameters: string[][] = [];
  const selects = checks.map(({ edge, sourceIds, targetIds }, edgeOrdinal) => {
    const sourceParameter = `$${parameters.push(sourceIds ?? [])}::text[]`;
    const targetParameter = `$${parameters.push(targetIds ?? [])}::text[]`;
    const join = edge.columns.map(c => `s.${ident(c.source)}=t.${ident(c.target)}`).join(" AND ");
    // Identifiers come only from the catalog and remain quoted; IDs stay bound.
    // An absent side binds [], so its IS NULL branch stays false without assuming an id column.
    return `SELECT ${edgeOrdinal}::int AS "edgeOrdinal",to_jsonb(s)->>'id' AS "sourceId",to_jsonb(t)->>'id' AS "targetId" FROM ${ident(edge.sourceSchema)}.${ident(edge.source)} s
       JOIN ${ident(edge.targetSchema)}.${ident(edge.target)} t ON ${join}
       WHERE ${sourceIds?.length ? `s.id=ANY(${sourceParameter})` : `${sourceParameter} IS NULL`} OR ${targetIds?.length ? `t.id=ANY(${targetParameter})` : `${targetParameter} IS NULL`}`;
  });
  if (selects.length) {
    const rows = await tx.$queryRawUnsafe<Array<{ edgeOrdinal: number; sourceId: string | null; targetId: string | null }>>(
      selects.join("\nUNION ALL\n"), ...parameters);
    for (const row of rows) {
      assert.ok(Number.isInteger(row.edgeOrdinal) && row.edgeOrdinal >= 0 && row.edgeOrdinal < checks.length,
        "Unexpected FK edge; cleanup refused");
      const { sourceIds, targetIds } = checks[row.edgeOrdinal];
      assert.ok(typeof row.sourceId === "string" && typeof row.targetId === "string" &&
        sourceIds?.includes(row.sourceId) && targetIds?.includes(row.targetId), "External FK/dependent row; cleanup refused");
    }
  }
}
