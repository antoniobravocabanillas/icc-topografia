import "server-only";
import type { Role } from "@prisma/client";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getWorkspaceForUser, hasWorkspaceAdminAccess } from "@/lib/terraqo/workspace-access";
import { listOwnedAccessCollections, ScopedSharingError } from "@/lib/terraqo/scoped-sharing";
import { listPublicationReviews, publicationReviewEnabled } from "@/lib/terraqo/publication-review";
import type { AccessInventoryView, PublicationReviewsView, ViewResult } from "@/lib/capability/s24-view-contract";

export async function loadAccessInventoryView(): Promise<ViewResult<AccessInventoryView>> {
  const session = await auth();
  if (!session?.user?.id) return { kind: "redirect", location: "/cuenta?callbackUrl=%2Fportal%2Faccesos" };
  if (process.env.TERRAQO_SCOPED_SHARING_V1 !== "true") return { kind: "not-found" };
  try {
    const rows = await listOwnedAccessCollections(session.user.id);
    return { kind: "data", data: { collections: rows.map(row => ({
      id: row.id, title: row.title, version: row.version,
      grants: row.grants.map(grant => ({ id: grant.id, inviteEmail: grant.inviteEmail,
        recipientLabel: grant.subjectUser?.name, scopes: grant.scopes, lifecycle: grant.lifecycle,
        expiresAt: grant.expiresAt.toISOString(), revokedAt: grant.revokedAt?.toISOString() ?? null })),
      publicProjection: row.publicProjection ? { slug: row.publicProjection.slug,
        revokedAt: row.publicProjection.revokedAt?.toISOString() ?? null } : null,
    })) } };
  } catch (error) {
    if (error instanceof ScopedSharingError && error.status === 409)
      return { kind: "redirect", location: "/portal?status=profile-required" };
    throw error;
  }
}

export async function loadPublicationReviewsView(): Promise<ViewResult<PublicationReviewsView>> {
  if (!publicationReviewEnabled()) return { kind: "not-found" };
  const session = await auth();
  if (!session?.user) return { kind: "redirect", location: "/cuenta?callbackUrl=/admin" };
  const role = session.user.role as Role | undefined;
  if (!role || !["ADMIN", "SUPER_ADMIN", "COMMERCIAL_ADMIN"].includes(role))
    return { kind: "redirect", location: "/admin" };
  if (!await hasWorkspaceAdminAccess(session.user.id, role))
    return { kind: "redirect", location: "/cuenta?error=workspace-access" };
  const workspace = await getWorkspaceForUser(session.user.id, role);
  if (!workspace) return { kind: "not-found" };
  const authority = await prisma.terraqoWorkspaceMember.findFirst({
    where: { workspaceId: workspace.id, userId: session.user.id, active: true,
      role: { in: ["OWNER", "ADMIN"] }, workspace: { active: true, deletedAt: null } },
    select: { id: true },
  });
  if (!authority) return { kind: "not-found" };
  const reviews = await listPublicationReviews(session.user.id, workspace.id);
  return { kind: "data", data: { reviews: reviews.map(review => ({
    id: review.id, collectionVersion: review.collectionVersion, scopeHash: review.scopeHash,
    decision: review.decision, comment: review.comment, revokedAt: review.revokedAt?.toISOString() || null,
    revokedReason: review.revokedReason, workspace: { name: review.workspace.name }, snapshot: review.snapshot,
  })) } };
}
