import assert from "node:assert/strict";
import { createRequire } from "node:module";

async function main() {
  const require = createRequire(import.meta.url);
  const originals = new Map<string, NodeModule | undefined>();
  const originalMode = process.env.TERRAQO_CAPABILITY_MODE;
  const originalSharing = process.env.TERRAQO_SCOPED_SHARING_V1;
  function stub(module: string, exports: object) {
    const id = require.resolve(module);
    originals.set(id, require.cache[id]);
    require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
  }
  let session: { user: { id: string; role: string } } | null = null;
  let workspaceAllowed = true;
  let authority = true;
  let reads = 0;
  let accessReads = 0;
  let profileRequired = false;
  let enabled = true;
  class ScopedSharingError extends Error { constructor(public status: number) { super("sharing"); } }
  stub("server-only", {});
  stub("../auth", { auth: async () => session });
  stub("../lib/prisma", { prisma: {
    terraqoWorkspaceMember: { findFirst: async (args: { where: unknown }) => {
      assert.deepEqual(args.where, { workspaceId: "workspace-a", userId: "reviewer-a", active: true,
        role: { in: ["OWNER", "ADMIN"] }, workspace: { active: true, deletedAt: null } });
      return authority ? { id: "membership-a" } : null;
    } },
  } });
  stub("../lib/terraqo/workspace-access", {
    hasWorkspaceAdminAccess: async (id: string) => { assert.equal(id, "reviewer-a"); return workspaceAllowed; },
    getWorkspaceForUser: async (id: string) => { assert.equal(id, "reviewer-a"); return { id: "workspace-a" }; },
  });
  stub("../lib/terraqo/scoped-sharing", {
    ScopedSharingError,
    listOwnedAccessCollections: async (id: string) => {
      accessReads++;
      assert.equal(id, "owner-a");
      if (profileRequired) throw new ScopedSharingError(409);
      return [{ id: "selection-a", title: "Owned selection", version: 3, privateInternalField: "do not serialize",
        grants: [{ id: "grant-a", inviteEmail: "recipient@example.invalid", subjectUser: { name: "Recipient", id: "private-user-id" },
          scopes: ["VIEW"], lifecycle: "ACTIVE", expiresAt: new Date("2027-01-01Z"), revokedAt: null, tokenHash: "private-hash" }],
        publicProjection: { slug: "public-a", revokedAt: null, snapshot: "private snapshot" } }];
    },
  });
  stub("../lib/terraqo/publication-review", {
    publicationReviewEnabled: () => enabled,
    listPublicationReviews: async (userId: string, workspaceId: string) => {
      reads++;
      assert.equal(userId, "reviewer-a"); assert.equal(workspaceId, "workspace-a");
      return [{ id: "review-a", collectionVersion: 2, scopeHash: "scope", decision: "PENDING", comment: null,
        revokedAt: new Date("2026-12-01Z"), revokedReason: null, workspace: { name: "Workspace", privateField: "secret" },
        snapshot: { items: [] }, requestedById: "private-requester" }];
    },
  });
  try {
    const { loadAccessInventoryView, loadPublicationReviewsView } = await import("../lib/server/capability/s24-page-views");
    const { GET: accessGET } = await import("../app/api/internal/capability/views/access-inventory/route");
    const { GET: reviewGET } = await import("../app/api/internal/capability/views/publication-reviews/route");
    const { GET: adminGET } = await import("../app/api/internal/capability/views/admin-shell/route");
    process.env.TERRAQO_SCOPED_SHARING_V1 = "true";
    process.env.TERRAQO_CAPABILITY_MODE = "web";
    assert.equal((await accessGET()).status, 404, "Internal view must not run on the web process");
    assert.equal(accessReads, 0);
    process.env.TERRAQO_CAPABILITY_MODE = "service";
    const anonymous = await accessGET();
    assert.equal(anonymous.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal((await anonymous.json()).kind, "redirect");
    assert.equal((await (await reviewGET()).json()).kind, "redirect");
    assert.equal(accessReads + reads, 0, "No private read before a real session");
    assert.equal((await adminGET(new Request("https://service.invalid/api/internal/capability/views/admin-shell?pathname=/admin/terraqo", {
      headers: { "x-user-id": "super-admin", "x-role": "SUPER_ADMIN" },
    }))).status, 404);

    session = { user: { id: "owner-a", role: "CUSTOMER" } };
    const access = await loadAccessInventoryView();
    assert.equal(access.kind, "data");
    if (access.kind !== "data") throw new Error("Expected access view");
    assert.equal(access.data.collections[0].grants[0].expiresAt, "2027-01-01T00:00:00.000Z");
    assert.doesNotMatch(JSON.stringify(access), /private|tokenHash|subjectUser/);
    profileRequired = true;
    assert.deepEqual(await loadAccessInventoryView(), { kind: "redirect", location: "/portal?status=profile-required" });
    profileRequired = false;
    assert.deepEqual(await loadPublicationReviewsView(), { kind: "redirect", location: "/admin" });
    assert.equal(reads, 0);

    session = { user: { id: "reviewer-a", role: "ADMIN" } };
    workspaceAllowed = false;
    assert.equal((await loadPublicationReviewsView()).kind, "redirect");
    workspaceAllowed = true; authority = false;
    assert.deepEqual(await loadPublicationReviewsView(), { kind: "not-found" });
    assert.equal(reads, 0, "A global role alone cannot read a workspace review queue");
    authority = true;
    const reviews = await loadPublicationReviewsView();
    assert.equal(reviews.kind, "data");
    assert.equal(reads, 1);
    assert.doesNotMatch(JSON.stringify(reviews), /privateField|private-requester|requestedById/);
    authority = false;
    assert.deepEqual(await loadPublicationReviewsView(), { kind: "not-found" });
    assert.equal(reads, 1, "Membership revocation must be checked on every view load");
    enabled = false;
    assert.deepEqual(await loadPublicationReviewsView(), { kind: "not-found" });

    // Exercise the actual renderer's loader branch: remote data never invokes
    // its local callback (which is the only import path to auth/Prisma).
    let localCalls = 0;
    stub("../lib/capability/view-client", { getCapabilityView: async (path: string) => {
      assert.equal(path, "/api/internal/capability/views/access-inventory");
      return Response.json({ kind: "data", data: { collections: [] } });
    } });
    const { resolveCapabilityView } = await import("../lib/capability/resolve-view");
    process.env.TERRAQO_CAPABILITY_MODE = "web";
    assert.deepEqual(await resolveCapabilityView("/api/internal/capability/views/access-inventory", async () => {
      localCalls++; throw new Error("Web executed privileged local loader");
    }), { collections: [] });
    assert.equal(localCalls, 0);
    console.log("PASS S24 view DTOs: real-session boundary, current membership, limited fields, private cache policy and web renderer without local auth/DB loader.");
  } finally {
    if (originalMode === undefined) delete process.env.TERRAQO_CAPABILITY_MODE; else process.env.TERRAQO_CAPABILITY_MODE = originalMode;
    if (originalSharing === undefined) delete process.env.TERRAQO_SCOPED_SHARING_V1; else process.env.TERRAQO_SCOPED_SHARING_V1 = originalSharing;
    for (const [id, original] of originals) {
      if (original) require.cache[id] = original; else delete require.cache[id];
    }
  }
}
main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
