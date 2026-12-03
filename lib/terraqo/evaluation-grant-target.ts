import { Prisma } from "@prisma/client";

export class EvaluationGrantTargetError extends Error {
  readonly status = 403;
  constructor() { super("El destinatario o el expediente no tienen autorización vigente para este uso."); }
}

/** A disclosure grant never creates workspace authority. The caller supplies a
 * consistent transaction snapshot and rechecks this boundary on every use.
 * Lock the workspace/member authority shared with permission mutations; the
 * runtime has SELECT-only access to identity, dossier and evaluator records. */
export async function requireEvaluationGrantTarget(tx: Prisma.TransactionClient, input: {
  evaluationDossierId: string;
  professionalProfileId: string;
  inviteEmail: string;
  recipientUserId?: string;
}) {
  const pointer = await tx.terraqoEvaluationDossier.findUnique({
    where: { id: input.evaluationDossierId }, select: { workspaceId: true },
  });
  if (!pointer) throw new EvaluationGrantTargetError();
  const workspace = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM icc."TerraqoWorkspace" WHERE id=${pointer.workspaceId}
      AND active=true AND "deletedAt" IS NULL FOR SHARE`);
  if (!workspace.length) throw new EvaluationGrantTargetError();
  const dossiers = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT d.id FROM icc."TerraqoEvaluationDossier" d
    JOIN icc."TerraqoWorkNeedRevision" r ON r.id=d."needRevisionId"
    JOIN icc."TerraqoWorkNeed" n ON n.id=r."needId" AND n."workspaceId"=d."workspaceId"
    WHERE d.id=${input.evaluationDossierId} AND d."workspaceId"=${pointer.workspaceId}
      AND d."professionalProfileId"=${input.professionalProfileId}
      AND d.lifecycle <> 'ARCHIVED' AND d."archivedAt" IS NULL`);
  if (!dossiers.length) throw new EvaluationGrantTargetError();
  const users = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM icc."User" WHERE lower(email)=${input.inviteEmail.toLowerCase()}
      AND "emailVerified" IS NOT NULL`);
  if (users.length !== 1 || (input.recipientUserId && users[0].id !== input.recipientUserId))
    throw new EvaluationGrantTargetError();
  const recipientUserId = users[0].id;
  const members = await tx.$queryRaw<Array<{ active: boolean; role: string }>>(Prisma.sql`
    SELECT active, role::text AS role FROM icc."TerraqoWorkspaceMember"
    WHERE "workspaceId"=${pointer.workspaceId} AND "userId"=${recipientUserId} FOR SHARE`);
  if (members.some(member => !member.active)) throw new EvaluationGrantTargetError();
  if (!members.some(member => ["OWNER", "ADMIN", "MANAGER"].includes(member.role))) {
    const evaluators = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT e.id FROM icc."TerraqoWorkspaceEvaluator" e
      JOIN icc."TerraqoWorkspaceEvaluatorAssignment" a
        ON a."evaluatorId"=e.id AND a."workspaceId"=e."workspaceId"
      WHERE e."workspaceId"=${pointer.workspaceId} AND e."userId"=${recipientUserId}
        AND e.active=true AND e."canReadEvaluations"=true AND a."dossierId"=${input.evaluationDossierId}`);
    if (!evaluators.length) throw new EvaluationGrantTargetError();
  }
  return { recipientUserId, workspaceId: pointer.workspaceId };
}
