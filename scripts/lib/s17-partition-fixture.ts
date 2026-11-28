import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { partitionWorkspace, type S17Partition } from "./s17-partition-contract";
import { assertPartitionLogicalReferences, deletePartitionGraph, guardPartitionGraph, type PartitionGraph } from "./s17-partition-cleanup";

export async function assertS17Guards(db: PrismaClient) {
  const rows = await db.$queryRaw<Array<{ name: string; enabled: string }>>`SELECT tgname AS name, tgenabled::text AS enabled
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='icc' AND (tgname LIKE 's17_%' OR tgname LIKE 'certificate_disclosure%')
    AND NOT tgisinternal ORDER BY tgname`;
  assert.deepEqual(rows, ["certificate_disclosure_event_guard", "certificate_disclosure_event_immutable",
    "certificate_disclosure_immutable", "s17_acceptance_guard", "s17_certificate_guard", "s17_closure_parent_guard",
    "s17_closure_revision_guard", "s17_collaboration_parties_guard", "s17_proposal_payload_guard"]
    .map(name => ({ name, enabled: "O" })));
}

/** Atomic fresh seed. A collision rolls back; the caller never owns an existing fixture. */
export async function seedS17Partition(db: PrismaClient, run: string, partition: S17Partition) {
  assert.notEqual(partition, "core", "Core must never seed accepted provenance");
  const workspace = partitionWorkspace(run), otherWorkspace = workspace + "-other";
  const owner = workspace + "-owner", author = workspace + "-author", otherOwner = workspace + "-outsider";
  const password = randomBytes(24).toString("base64url"), passwordHash = await bcrypt.hash(password, 10);
  return db.$transaction(async tx => {
    for (const [id, name] of [[owner, "Responsable S17"], [author, "Profesional S17"], [otherOwner, "Otra empresa S17"]])
      await tx.user.create({ data: { id, email: id + "@example.invalid", name, passwordHash,
        emailVerified: new Date(), role: id === author ? "CUSTOMER" : "ADMIN" } });
    for (const [id, ownerUserId] of [[workspace, owner], [otherWorkspace, otherOwner]]) {
      await tx.terraqoWorkspace.create({ data: { id, slug: id, name: "Empresa S17", type: "CLIENT_COMPANY", ownerUserId,
        members: { create: { userId: ownerUserId, role: "OWNER" } },
        modules: { create: [{ code: "PROFESSIONAL_MESSAGING", active: true }, { code: "TERRAQO_MEET", active: true }] } } });
    }
    const profile = await tx.terraqoProfessionalProfile.create({ data: { userId: author, visibility: "PRIVATE", liveCvEnabled: false } });
    const conversation = await tx.terraqoConversation.create({ data: { workspaceId: workspace, createdById: owner,
      title: "Seguimiento sintético S17", participants: { create: [{ userId: owner }, { userId: author }] } } });
    const acceptedAt = new Date();
    const collaboration = await tx.terraqoCollaboration.create({ data: { workspaceId: workspace,
      conversationId: conversation.id, professionalUserId: author, status: "ACCEPTED", acceptedRevisionNo: 1, acceptedAt } });
    const proposal = await tx.terraqoCollaborationProposal.create({ data: { collaborationId: collaboration.id,
      revisionNo: 1, scope: "Alcance sintético de seguimiento " + run, roleTitle: "Seguimiento S17", deliverables: ["Plano sintético"],
      status: "ACCEPTED", createdById: owner, decidedById: author, decidedAt: acceptedAt,
      operationKey: randomUUID(), operationFingerprint: run,
      acceptances: { create: [{ party: "WORKSPACE", actorId: owner, acceptedAt }, { party: "PROFESSIONAL", actorId: author, acceptedAt }] } } });
    const graph: PartitionGraph = { User: [owner, author, otherOwner], TerraqoWorkspace: [workspace, otherWorkspace],
      TerraqoProfessionalProfile: [profile.id], TerraqoConversation: [conversation.id],
      TerraqoCollaboration: [collaboration.id], TerraqoCollaborationProposal: [proposal.id],
      TerraqoWorkspaceMember: (await tx.terraqoWorkspaceMember.findMany({ where: { workspaceId: { in: [workspace, otherWorkspace] } } })).map(r => r.id),
      TerraqoWorkspaceModule: (await tx.terraqoWorkspaceModule.findMany({ where: { workspaceId: { in: [workspace, otherWorkspace] } } })).map(r => r.id),
      TerraqoConversationParticipant: (await tx.terraqoConversationParticipant.findMany({ where: { conversationId: conversation.id } })).map(r => r.id),
      TerraqoCollaborationAcceptance: (await tx.terraqoCollaborationAcceptance.findMany({ where: { proposalId: proposal.id } })).map(r => r.id) };
    let certificateId: string | undefined;
    if (partition === "disclosure") {
      const closure = await tx.terraqoCollaborationClosure.create({ data: { collaborationId: collaboration.id } });
      const revision = await tx.terraqoClosureRevision.create({ data: { closureId: closure.id, acceptedProposalId: proposal.id,
        revisionNo: 1, contribution: "Contribución sintética revisada", result: "Resultado sintético aceptado", deliverables: ["Plano sintético"],
        status: "ACCEPTED", createdById: owner, decidedById: author, submittedAt: acceptedAt, decidedAt: acceptedAt,
        operationKey: randomUUID(), operationFingerprint: run } });
      await tx.terraqoCollaborationClosure.update({ where: { id: closure.id }, data: { currentRevisionId: revision.id } });
      const certificate = await tx.terraqoCollaborationCertificate.create({ data: { closureId: closure.id, closureRevisionId: revision.id,
        workspaceName: "Empresa S17", professionalName: "Profesional S17", roleTitle: proposal.roleTitle, scope: proposal.scope,
        proposalRevisionNo: 1, closureRevisionNo: 1, contribution: revision.contribution, result: revision.result,
        deliverables: revision.deliverables, privateByDefault: true, issuedById: author } });
      certificateId = certificate.id;
      graph.TerraqoCollaborationClosure = [closure.id]; graph.TerraqoClosureRevision = [revision.id];
      graph.TerraqoCollaborationCertificate = [certificate.id];
      await tx.terraqoCollaboration.update({ where: { id: collaboration.id }, data: { status: "CLOSED" } });
    }
    return { run, workspace, otherWorkspace, owner, author, otherOwner, password, collaboration, proposal, certificateId, graph };
  }, { isolationLevel: "Serializable", timeout: 45_000 });
}
export type S17PartitionFixture = Awaited<ReturnType<typeof seedS17Partition>>;

export async function cleanS17Partition(db: PrismaClient, f: S17PartitionFixture) {
  const actors = [f.owner, f.author, f.otherOwner];
  const failures: unknown[] = [];
  let observedGraph = f.graph;
  try {
    await db.$transaction(async tx => {
      const { graph, tokens } = await guardPartitionGraph(tx, f);
      observedGraph = graph;
      for (const token of tokens) await tx.verificationToken.delete({ where: { token: token.token } });
      await deletePartitionGraph(tx, graph);
    }, { isolationLevel: "Serializable", timeout: 45_000 });
  } catch (error) { failures.push(error); }
  // Reconcile even after a lost COMMIT response. Never retry ambiguous mutations.
  const observer = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  try {
    await observer.$transaction(async tx => {
      for (const [name, ids] of Object.entries(observedGraph)) {
        assert.match(name, /^[A-Za-z]+$/);
        const rows = await tx.$queryRawUnsafe<Array<{ count: number }>>(
          `SELECT count(*)::int AS count FROM icc."${name}" WHERE id=ANY($1::text[])`, ids);
        assert.equal(rows[0].count, 0, "Owned graph survived cleanup");
      }
      await assertPartitionLogicalReferences(tx, f, observedGraph);
      assert.equal(await tx.verificationToken.count({ where: { identifier: { in: actors.map(id => `web-cv-session:${id}`) } } }), 0);
      assert.equal(await tx.activityLog.count({ where: { OR: [{ actorId: { in: actors } },
        { terraqoWorkspaceId: { in: [f.workspace, f.otherWorkspace] } }, { entityId: { in: Object.values(observedGraph).flat() } }] } }), 0);
      assert.equal(await tx.terraqoCertificateDisclosure.count({ where: { createdById: { in: actors } } }), 0);
      assert.equal(await tx.terraqoCertificateDisclosureEvent.count({ where: { actorId: { in: actors } } }), 0);
    }, { isolationLevel: "RepeatableRead", timeout: 45_000 });
    await assertS17Guards(observer);
  } catch (error) { failures.push(error); }
  finally { await observer.$disconnect(); }
  if (failures.length) throw new AggregateError(failures, "Cleanup failed or ambiguous; independent reconciliation attempted; no retry");
}
