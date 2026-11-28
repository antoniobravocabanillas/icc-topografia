import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { partitionWorkspace } from "./s17-partition-contract";
import type { PartitionGraph } from "./s17-partition-cleanup";

/** Exclusive one-object manifest. The hosted operator provisions/verifies these exact
 * bytes before running; this runner never uploads or deletes provider objects.
 * Local tests use the same manifest in the application's existing local media store. */
export async function coreMedia(run: string) {
  assert.match(run, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  const bytes = await readFile(new URL("../fixtures/public-archive/media/nivelacion.webp", import.meta.url));
  return { store: "terraqo-worklog-evidence", key: `worklog-evidence/s17-core/${run}/reference.webp`,
    sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, bytes };
}

/** Seed only prerequisites. No conversation, proposal, acceptance, closure or certificate. */
export async function seedS17Core(db: PrismaClient, run: string) {
  const workspace = partitionWorkspace(run), otherWorkspace = workspace + "-other";
  const owner = workspace + "-owner", author = workspace + "-author", otherOwner = workspace + "-outsider";
  const password = randomBytes(24).toString("base64url"), passwordHash = await bcrypt.hash(password, 10);
  const media = await coreMedia(run);
  return db.$transaction(async tx => {
    assert.equal(await tx.terraqoWorklogMedia.count({ where: { storageKey: media.key } }), 0);
    for (const [id, name] of [[owner, "Responsable S17"], [author, "Profesional S17"], [otherOwner, "Otra empresa S17"]])
      await tx.user.create({ data: { id, email: id + "@example.invalid", name, passwordHash,
        emailVerified: new Date(), role: id === author ? "CUSTOMER" : "ADMIN" } });
    for (const [id, ownerUserId] of [[workspace, owner], [otherWorkspace, otherOwner]])
      await tx.terraqoWorkspace.create({ data: { id, slug: id, name: "Empresa S17", type: "CLIENT_COMPANY", ownerUserId,
        members: { create: { userId: ownerUserId, role: "OWNER" } },
        modules: { create: [{ code: "PROFESSIONAL_MESSAGING", active: true }, { code: "TERRAQO_MEET", active: true }] } } });
    const profile = await tx.terraqoProfessionalProfile.create({ data: { userId: author, username: "s17-" + run,
      visibility: "PUBLIC", liveCvVisibility: "PUBLIC", liveCvEnabled: true, status: "AVAILABLE" } });
    const need = await tx.terraqoWorkNeed.create({ data: { workspaceId: workspace, createdById: owner,
      operationKey: run, operationFingerprint: run } });
    const needRevision = await tx.terraqoWorkNeedRevision.create({ data: { needId: need.id, createdById: owner,
      revisionNo: 1, title: "Inspección sintética S17", problem: "Medición sintética", activities: ["Inspección"],
      contentHash: media.sha256, operationKey: run, operationFingerprint: run } });
    await tx.terraqoWorkNeed.update({ where: { id: need.id }, data: { currentRevisionId: needRevision.id } });
    const entry = await tx.terraqoWorklogEntry.create({ data: { authorId: author, professionalProfileId: profile.id,
      title: "Referencia sintética S17", summary: "Inspección de muelle sintética", occurredAt: new Date("2026-11-20T12:00:00Z"),
      visibility: "PUBLIC", lifecycle: "PUBLISHED" } });
    const revision = await tx.terraqoWorklogRevision.create({ data: { worklogId: entry.id, createdById: author,
      title: entry.title, summary: entry.summary, revisionNo: 1, contentHash: media.sha256 } });
    await tx.terraqoWorklogEntry.update({ where: { id: entry.id }, data: { currentRevisionId: revision.id } });
    const photo = await tx.terraqoWorklogMedia.create({ data: { worklogId: entry.id, storageKey: media.key,
      fileName: "referencia.webp", contentType: "image/webp", size: media.size, sha256: media.sha256 } });
    const graph: PartitionGraph = { User: [owner, author, otherOwner], TerraqoWorkspace: [workspace, otherWorkspace],
      TerraqoProfessionalProfile: [profile.id], TerraqoWorkNeed: [need.id], TerraqoWorkNeedRevision: [needRevision.id],
      TerraqoWorklogEntry: [entry.id], TerraqoWorklogRevision: [revision.id], TerraqoWorklogMedia: [photo.id],
      TerraqoWorkspaceMember: (await tx.terraqoWorkspaceMember.findMany({ where: { workspaceId: { in: [workspace, otherWorkspace] } } })).map(r => r.id),
      TerraqoWorkspaceModule: (await tx.terraqoWorkspaceModule.findMany({ where: { workspaceId: { in: [workspace, otherWorkspace] } } })).map(r => r.id) };
    return { run, workspace, otherWorkspace, owner, author, otherOwner, publisher: author, password, profile: profile.id,
      revision: needRevision.id, solo: { id: entry.id, revision: revision.id, contentHash: media.sha256, title: entry.title, summary: entry.summary! },
      photoId: photo.id, media, graph };
  }, { isolationLevel: "Serializable", timeout: 45_000 });
}
export type S17CoreFixture = Awaited<ReturnType<typeof seedS17Core>>;
