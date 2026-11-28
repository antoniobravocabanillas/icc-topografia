import assert from "node:assert/strict";
import { PrismaClient, type Prisma } from "@prisma/client";
import type { OwnedIds } from "./s16-collaboration-fixture";
import { assertS17Guards } from "./s17-partition-fixture";
import { assertBilateralPartitionFKs, type PartitionGraph } from "./s17-partition-cleanup";
import type { S17CoreFixture } from "./s17-core-fixture";
type Tx = Prisma.TransactionClient;
const q = (s: string) => '"' + s.replaceAll('"', '""') + '"';

/** Roots are receipts from actual operations, including the intentionally lost ack.
 * Never discover roots by workspace/actor and never adopt an unknown dependent. */
export async function coreGraph(tx: Tx, f: S17CoreFixture, ids: OwnedIds): Promise<PartitionGraph> {
  const graph = structuredClone(f.graph);
  const put = (table: string, rows: { id: string }[]) => { graph[table] = rows.map(r => r.id); };
  for (const values of [ids.dossiers, ids.requests ?? [], ids.conversations, ids.collaborations, ids.closures, ids.certificates])
    assert.ok(values.length <= 1);
  assert.ok(ids.revisions.length <= 2);
  graph.TerraqoEvaluationDossier = [...ids.dossiers]; graph.TerraqoConversationRequest = [...(ids.requests ?? [])];
  graph.TerraqoConversation = [...ids.conversations]; graph.TerraqoCollaboration = [...ids.collaborations];
  graph.TerraqoCollaborationClosure = [...ids.closures]; graph.TerraqoClosureRevision = [...ids.revisions];
  graph.TerraqoCollaborationCertificate = [...ids.certificates];
  const sources = await tx.terraqoEvaluationSource.findMany({ where: { dossierId: { in: ids.dossiers } } });
  assert.equal(sources.length, ids.dossiers.length);
  for (const r of sources) { assert.equal(r.addedById, f.owner); assert.equal(r.worklogRevisionId, f.solo.revision);
    assert.equal(r.accessKind, "PUBLIC_CV"); assert.equal(r.accessReferenceId, f.solo.id); }
  put("TerraqoEvaluationSource", sources);
  const participants = await tx.terraqoConversationParticipant.findMany({ where: { conversationId: { in: ids.conversations } } });
  assert.deepEqual(participants.map(r => r.userId).sort(), ids.conversations.length ? [f.owner, f.author].sort() : []);
  put("TerraqoConversationParticipant", participants);
  const proposals = await tx.terraqoCollaborationProposal.findMany({ where: { collaborationId: { in: ids.collaborations } } });
  assert.equal(proposals.length, ids.collaborations.length);
  for (const r of proposals) { assert.equal(r.createdById, f.owner); assert.equal(r.revisionNo, 1);
    assert.ok(ids.proposalKeys?.includes(r.operationKey), "Unobserved proposal operation"); }
  put("TerraqoCollaborationProposal", proposals);
  const acceptances = await tx.terraqoCollaborationAcceptance.findMany({ where: { proposalId: { in: graph.TerraqoCollaborationProposal } } });
  assert.deepEqual(acceptances.map(r => [r.party, r.actorId]).sort(), proposals.flatMap(p =>
    p.status === "ACCEPTED" ? [["WORKSPACE", f.owner], ["PROFESSIONAL", f.author]] : [["WORKSPACE", f.owner]]).sort());
  put("TerraqoCollaborationAcceptance", acceptances);
  const references = await tx.terraqoClosureReference.findMany({ where: { closureRevisionId: { in: ids.revisions } } });
  assert.equal(references.length, ids.revisions.length);
  for (const r of references) assert.equal(r.worklogRevisionId, f.solo.revision);
  put("TerraqoClosureReference", references);
  // Only these exact application-generated context tuples are owned. The inverse
  // logical scan below rejects references from other conversations too.
  const contexts = await tx.terraqoConversationContext.findMany({ where: { conversationId: { in: ids.conversations } } });
  for (const r of contexts) {
    assert.ok((r.kind === "EVALUATION" && ids.dossiers.includes(r.referenceId) && r.createdById === f.owner) ||
      (r.kind === "PROPOSAL" && graph.TerraqoCollaborationProposal.includes(r.referenceId) && r.createdById === f.author) ||
      (r.kind === "CLOSURE" && ids.certificates.length === 1 && ids.revisions.at(-1) === r.referenceId && r.createdById === f.author),
      "Unreviewed context tuple");
  }
  assert.ok(contexts.length <= 3);
  put("TerraqoConversationContext", contexts);
  return graph;
}

// Catalog-discovered inverse logical columns complement, never replace, the FK
// catalog. No wildcard deletes, ignored tables, cascade assumptions or grants.
async function logicalColumns(tx: Tx) {
  // information_schema hides tables the runtime cannot read. Catalog discovery
  // deliberately includes them: missing SELECT/LOCK authority must fail closed.
  return tx.$queryRaw<Array<{ table: string; column: string }>>`SELECT c.relname AS "table",a.attname AS "column"
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='icc' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN
    ('referenceId','accessReferenceId','entityId','ownerKey','storageKey') ORDER BY c.relname,a.attname`;
}
export async function assertCoreLogical(tx: Tx, f: S17CoreFixture, graph: PartitionGraph, absent = false) {
  const columns = await logicalColumns(tx);
  const keys = [...Object.values(graph).flat(), f.media.key,
    ...f.graph.User.map(id => 'user:' + id), ...f.graph.TerraqoWorkspace.map(id => 'workspace:' + id)];
  if (!columns.length) throw new Error("Logical catalog unavailable");
  const sql = columns.map((c, i) => `SELECT ${i}::int AS ordinal,to_jsonb(t)->>'id' AS id FROM icc.${q(c.table)} t WHERE ${q(c.column)}=ANY($1::text[])`).join(" UNION ALL ");
  for (const row of await tx.$queryRawUnsafe<Array<{ ordinal: number; id: string | null }>>(sql, keys)) {
    assert.ok(Number.isInteger(row.ordinal) && columns[row.ordinal]);
    assert.ok(!absent && row.id && graph[columns[row.ordinal].table]?.includes(row.id), "External logical reference; cleanup refused");
  }
  // Actor-linked activity must never be silently absorbed into this operation graph.
  assert.equal(await tx.activityLog.count({ where: { OR: [{ actorId: { in: f.graph.User } },
    { terraqoWorkspaceId: { in: f.graph.TerraqoWorkspace } }] } }), 0);
}

/** One roundtrip for the exact manifest, retaining row locks for every table.
 * CTEs use materialized SELECT FOR UPDATE, not an unlocked UNION projection. */
export async function assertCoreRows(tx: Tx, graph: PartitionGraph, absent = false) {
  const entries = Object.entries(graph).sort(([a], [b]) => a.localeCompare(b));
  assert.ok(entries.length > 0);
  const parameters = entries.map(([, ids]) => ids);
  if (absent) {
    const sql = entries.map(([table], i) => `SELECT ${i}::int AS "coreOrdinal",count(*)::int AS count FROM icc.${q(table)} WHERE id=ANY($${i + 1}::text[])`).join(" UNION ALL ");
    const rows = await tx.$queryRawUnsafe<Array<{ coreOrdinal: number; count: number }>>(sql, ...parameters);
    assert.deepEqual(rows.sort((a, b) => a.coreOrdinal - b.coreOrdinal), entries.map((_, coreOrdinal) => ({ coreOrdinal, count: 0 })),
      "Owned core graph survived cleanup");
    return;
  }
  const ctes = entries.map(([table], i) => `locked_${i} AS MATERIALIZED (SELECT id FROM icc.${q(table)} WHERE id=ANY($${i + 1}::text[]) ORDER BY id FOR UPDATE)`);
  const sql = `WITH ${ctes.join(",")} ` + entries.map((_, i) => `SELECT ${i}::int AS "coreOrdinal",id FROM locked_${i}`).join(" UNION ALL ");
  const found = entries.map(() => [] as string[]);
  for (const row of await tx.$queryRawUnsafe<Array<{ coreOrdinal: number; id: string }>>(sql, ...parameters)) {
    assert.ok(Number.isInteger(row.coreOrdinal) && row.coreOrdinal >= 0 && row.coreOrdinal < entries.length);
    found[row.coreOrdinal].push(row.id);
  }
  for (const [i, [, ids]] of entries.entries()) assert.deepEqual(found[i].sort(), [...ids].sort(), "Core manifest drift");
}

export async function guardCoreGraph(tx: Tx, f: S17CoreFixture, graph: PartitionGraph) {
  await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '3s'");
  await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '30s'");
  const logical = await logicalColumns(tx);
  const locks = [...new Set([...logical.map(c => c.table), "ActivityLog", "VerificationToken"])].sort();
  await tx.$executeRawUnsafe(`LOCK TABLE ${locks.map(table => `icc.${q(table)}`).join(",")} IN SHARE ROW EXCLUSIVE MODE`);
  await assertCoreRows(tx, graph);
  for (const [id, ownerUserId] of [[f.workspace, f.owner], [f.otherWorkspace, f.otherOwner]]) {
    const row = await tx.terraqoWorkspace.findUniqueOrThrow({ where: { id } });
    assert.equal(row.slug, id); assert.equal(row.ownerUserId, ownerUserId);
  }
  for (const id of f.graph.User) assert.equal((await tx.user.findUniqueOrThrow({ where: { id } })).email, id + "@example.invalid");
  await assertBilateralPartitionFKs(tx, graph);
  await assertCoreLogical(tx, f, graph);
  const tokens = await tx.verificationToken.findMany({ where: { identifier: { in: f.graph.User.map(id => `web-cv-session:${id}`) } } });
  assert.ok(tokens.length <= 1);
  for (const token of tokens) assert.equal(token.identifier, `web-cv-session:${f.author}`);
  return tokens;
}

export async function cleanS17Core(db: PrismaClient, f: S17CoreFixture, graph: PartitionGraph) {
  const failures: unknown[] = [];
  try {
    await db.$transaction(async tx => {
      const tokens = await guardCoreGraph(tx, f, graph);
      for (const token of tokens) await tx.verificationToken.delete({ where: { token: token.token } });
      for (const [table, ids] of [["TerraqoCollaborationClosure", graph.TerraqoCollaborationClosure ?? []],
        ["TerraqoWorkNeed", graph.TerraqoWorkNeed], ["TerraqoWorklogEntry", graph.TerraqoWorklogEntry]] as const)
        await tx.$executeRawUnsafe(`UPDATE icc.${q(table)} SET "currentRevisionId"=NULL WHERE id=ANY($1::text[])`, ids);
      for (const table of ["TerraqoConversationContext", "TerraqoCollaborationCertificate", "TerraqoClosureReference",
        "TerraqoClosureRevision", "TerraqoCollaborationClosure", "TerraqoCollaborationAcceptance", "TerraqoCollaborationProposal",
        "TerraqoCollaboration", "TerraqoConversationRequest", "TerraqoConversationParticipant", "TerraqoConversation",
        "TerraqoEvaluationSource", "TerraqoEvaluationDossier", "TerraqoWorkNeedRevision", "TerraqoWorkNeed",
        "TerraqoWorklogMedia", "TerraqoWorklogRevision", "TerraqoWorklogEntry", "TerraqoProfessionalProfile",
        "TerraqoWorkspaceModule", "TerraqoWorkspaceMember", "TerraqoWorkspace", "User"])
        if (graph[table]?.length) await tx.$executeRawUnsafe(`DELETE FROM icc.${q(table)} WHERE id=ANY($1::text[])`, graph[table]);
    }, { isolationLevel: "Serializable", timeout: 45_000 });
  } catch (error) { failures.push(error); }
  // Independent reconciliation even on an unknown COMMIT result; never replay deletion.
  const observer = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  try {
    await observer.$transaction(async tx => {
      await assertCoreRows(tx, graph, true);
      await assertCoreLogical(tx, f, graph, true);
      assert.equal(await tx.verificationToken.count({ where: { identifier: { in: f.graph.User.map(id => `web-cv-session:${id}`) } } }), 0);
    }, { isolationLevel: "RepeatableRead", timeout: 45_000 });
    await assertS17Guards(observer);
  } catch (error) { failures.push(error); }
  finally { await observer.$disconnect(); }
  if (failures.length) throw new AggregateError(failures, "Core cleanup refused or ambiguous; no receipt");
}
