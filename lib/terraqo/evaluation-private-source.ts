import type { Prisma } from "@prisma/client";
import { authorizedEvaluationGrant } from "./scoped-sharing";
import { constrainAllowedFields } from "./evaluation-source-policy";

/** Explicit email permissions are valid only in their named dossier. Legacy
 * direct user grants retain their original semantics; email invitations never
 * acquire evaluation authority merely by permitting collection viewing. */
export async function privateEvaluationSourcePolicy(tx: Prisma.TransactionClient, userId: string, source: {
  dossierId?: string; accessReferenceId: string | null; worklogRevisionId: string; accessSnapshot: Prisma.JsonValue;
}) {
  if (!source.accessReferenceId) return null;
  const grant = await tx.terraqoAccessGrant.findFirst({
    where: { id: source.accessReferenceId, lifecycle: "ACTIVE", revokedAt: null, expiresAt: { gt: new Date() },
      scopes: { has: "VIEW_COLLECTION" }, collection: { lifecycle: { not: "ARCHIVED" }, archivedAt: null } },
    select: { id: true, collectionId: true, evaluationDossierId: true, inviteEmail: true, subjectUserId: true },
  });
  if (!grant) return null;
  if (grant.evaluationDossierId) {
    if (!source.dossierId || grant.evaluationDossierId !== source.dossierId) return null;
    const authorized = await authorizedEvaluationGrant(tx, { userId, grantId: grant.id, dossierId: source.dossierId });
    const item = authorized?.collection.items.find(item => item.revisionId === source.worklogRevisionId);
    if (!item || item.revision.worklog.deletedAt || item.revision.worklog.lifecycle !== "PUBLISHED"
      || item.revision.worklog.currentRevisionId !== source.worklogRevisionId) return null;
    return { allowedFields: constrainAllowedFields(item.allowedFields, source.accessSnapshot) };
  }
  if (grant.inviteEmail || grant.subjectUserId !== userId) return null;
  const item = await tx.terraqoShareCollectionItem.findFirst({
    where: { collectionId: grant.collectionId, revisionId: source.worklogRevisionId,
      revision: { currentFor: { lifecycle: "PUBLISHED", deletedAt: null } } },
    select: { allowedFields: true },
  });
  return item ? { allowedFields: constrainAllowedFields(item.allowedFields, source.accessSnapshot) } : null;
}
