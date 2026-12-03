import type { Prisma } from "@prisma/client";
import { authorizedEvaluationGrant } from "./scoped-sharing";
import { constrainAllowedFields } from "./evaluation-source-policy";

/** Explicit email permissions are valid only in their named dossier. Legacy
 * direct user grants retain their original semantics; email invitations never
 * acquire evaluation authority merely by permitting collection viewing. */
type PrivateEvaluationSource = {
  dossierId?: string; accessReferenceId: string | null; worklogRevisionId: string; accessSnapshot: Prisma.JsonValue;
};

/** Create only inside a read transaction. Pending promises are shared, never
 * authorization results across requests, actors, transactions or mutations. */
export function createPrivateEvaluationSourceReader(tx: Prisma.TransactionClient, userId: string) {
  const grants = new Map<string, ReturnType<typeof loadGrant>>();
  const authorizations = new Map<string, ReturnType<typeof authorizedEvaluationGrant>>();
  const items = new Map<string, ReturnType<typeof loadItem>>();
  const loadGrant = async (grantId: string) => tx.terraqoAccessGrant.findFirst({
    where: { id: grantId, lifecycle: "ACTIVE", revokedAt: null, expiresAt: { gt: new Date() },
      scopes: { has: "VIEW_COLLECTION" }, collection: { lifecycle: { not: "ARCHIVED" }, archivedAt: null } },
    select: { id: true, collectionId: true, evaluationDossierId: true, inviteEmail: true, subjectUserId: true, expiresAt: true },
  });
  const loadItem = async (collectionId: string, revisionId: string) => tx.terraqoShareCollectionItem.findFirst({
    where: { collectionId, revisionId,
      revision: { currentFor: { lifecycle: "PUBLISHED", deletedAt: null } } },
    select: { allowedFields: true },
  });
  return async (source: PrivateEvaluationSource) => {
    if (!source.accessReferenceId) return null;
    if (!grants.has(source.accessReferenceId)) grants.set(source.accessReferenceId, loadGrant(source.accessReferenceId));
    const grant = await grants.get(source.accessReferenceId)!;
    if (!grant || grant.expiresAt.getTime() <= Date.now()) return null;
    if (grant.evaluationDossierId) {
      if (!source.dossierId || grant.evaluationDossierId !== source.dossierId) return null;
      const key = JSON.stringify([grant.id, source.dossierId]);
      if (!authorizations.has(key)) authorizations.set(key, authorizedEvaluationGrant(tx, { userId, grantId: grant.id, dossierId: source.dossierId }));
      const authorized = await authorizations.get(key)!;
      // Expiry is wall-clock based even when database rows share one snapshot.
      if (!authorized || authorized.expiresAt.getTime() <= Date.now()) return null;
      const item = authorized?.collection.items.find(item => item.revisionId === source.worklogRevisionId);
      if (!item || item.revision.worklog.deletedAt || item.revision.worklog.lifecycle !== "PUBLISHED"
        || item.revision.worklog.currentRevisionId !== source.worklogRevisionId) return null;
      return { allowedFields: constrainAllowedFields(item.allowedFields, source.accessSnapshot) };
    }
    if (grant.inviteEmail || grant.subjectUserId !== userId) return null;
    const key = JSON.stringify([grant.collectionId, source.worklogRevisionId]);
    if (!items.has(key)) items.set(key, loadItem(grant.collectionId, source.worklogRevisionId));
    const item = await items.get(key)!;
    return item ? { allowedFields: constrainAllowedFields(item.allowedFields, source.accessSnapshot) } : null;
  };
}

export async function privateEvaluationSourcePolicy(tx: Prisma.TransactionClient, userId: string, source: PrivateEvaluationSource) {
  return createPrivateEvaluationSourceReader(tx, userId)(source);
}
