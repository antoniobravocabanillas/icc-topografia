import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { terraqoAccessGrantCreateSchema } from "../lib/validations/terraqo";
import { buildPublicationSnapshot, publicationSnapshotHash, type PublicationSource } from "../lib/terraqo/publication-review-policy";
import { createCollectionGrant } from "../lib/terraqo/scoped-sharing";
import { requireEvaluationGrantTarget, EvaluationGrantTargetError } from "../lib/terraqo/evaluation-grant-target";

const base = { expectedVersion: 1, inviteEmail: "reader@example.invalid", scopes: ["VIEW_COLLECTION"],
  expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
const explicit = { ...base, scopes: ["VIEW_COLLECTION", "USE_IN_EVALUATION_DOSSIER"], evaluationDossierId: "dossier" };
assert.equal(terraqoAccessGrantCreateSchema.safeParse(base).success, true);
assert.equal(terraqoAccessGrantCreateSchema.safeParse(explicit).success, true);
for (const invalid of [
  { ...explicit, evaluationDossierId: undefined },
  { ...explicit, scopes: ["VIEW_COLLECTION"] },
  { ...explicit, scopes: ["USE_IN_EVALUATION_DOSSIER"] },
  { ...explicit, inviteEmail: undefined, subjectUserId: "cm12345678901234567890123" },
]) assert.equal(terraqoAccessGrantCreateSchema.safeParse(invalid).success, false);

const source: PublicationSource = { id: "collection", version: 1, title: "Selected", description: null,
  items: [{ allowedFields: ["title"], includeMedia: false, mediaIds: [], revision: {
    id: "revision", revisionNo: 1, contentHash: "hash", title: "Selected", summary: "Private",
    outcome: null, contributionRole: null, responsibilities: [], methods: [], tools: [],
    worklog: { id: "worklog", workspaceId: "company", deletedAt: null,
      occurredAt: new Date("2026-01-01Z"), locationLabel: null, media: [] },
  } }] };
const inviteTarget = { email: base.inviteEmail, expiresAt: "2026-12-01T00:00:00.000Z", download: false };
const legacy = buildPublicationSnapshot(source, "company", undefined, { inviteTarget });
assert.equal(publicationSnapshotHash(legacy), createHash("sha256").update(JSON.stringify({
  policy: "enterprise-publication-v1", destination: "INVITED_SELECTION", inviteTarget,
  collectionId: "collection", collectionVersion: 1, workspaceId: "company", title: "Selected", description: null,
  items: [{ revisionId: "revision", revisionNo: 1, contentHash: "hash", worklogId: "worklog", fields: { title: "Selected" }, mediaIds: [] }],
})).digest("hex"), "Legacy invitation JSON/hash must stay byte-compatible.");
const hash = (id?: string) => publicationSnapshotHash(buildPublicationSnapshot(source, "company", undefined,
  { inviteTarget: { ...inviteTarget, ...(id ? { evaluationDossierId: id } : {}) } }));
assert.equal(new Set([hash(), hash("dossier-a"), hash("dossier-b")]).size, 3);

async function run() {
  let workspace = true, dossier = true, verified = true, suspended = false, admin = true, evaluator = false;
  let writes = 0;
  let existing: Record<string, unknown> | null = null;
  const tx = {
    $queryRaw: async (sql: { strings: readonly string[]; values: unknown[] }) => {
      const query = sql.strings.join("");
      if (query.includes('TerraqoEvaluationDossier') || query.includes('FROM icc."User"') || query.includes('TerraqoWorkspaceEvaluator'))
        assert.doesNotMatch(query, /FOR (SHARE|UPDATE)/, "SELECT-only runtime tables must not require UPDATE privileges.");
      if (query.includes('TerraqoWorkspaceMember')) return suspended ? [{ active: false, role: "ADMIN" }] : admin ? [{ active: true, role: "ADMIN" }] : [];
      if (query.includes('TerraqoWorkspaceEvaluator')) return evaluator ? [{ id: "evaluator" }] : [];
      if (query.includes('FROM icc."User"')) return verified ? [{ id: "recipient" }] : [];
      if (query.includes('TerraqoEvaluationDossier')) {
        assert.ok(sql.values.includes("profile"), "The SQL predicate binds the source professional profile.");
        return dossier ? [{ id: "dossier" }] : [];
      }
      if (query.includes('TerraqoWorkspace')) return workspace ? [{ id: "workspace" }] : [];
      return [{ id: "collection" }];
    },
    terraqoEvaluationDossier: { findUnique: async () => ({ workspaceId: "workspace" }) },
    terraqoShareCollection: {
      findFirst: async () => ({ id: "collection", professionalProfileId: "profile", version: 1, items: [] }),
      findUnique: async () => ({ version: 1 }), update: async () => { writes++; },
    },
    terraqoShareCollectionItem: { findFirst: async () => null },
    terraqoAccessGrant: {
      findUnique: async () => existing,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        writes++; existing = { ...data, id: "grant", lifecycle: "ACTIVE", createdAt: new Date() }; return existing;
      },
    },
  };
  const target = { evaluationDossierId: "dossier", professionalProfileId: "profile", inviteEmail: base.inviteEmail, recipientUserId: "recipient" };
  const client = tx as unknown as Prisma.TransactionClient;
  assert.equal((await requireEvaluationGrantTarget(client, target)).recipientUserId, "recipient");
  for (const change of [() => { workspace = false; }, () => { dossier = false; }, () => { verified = false; },
    () => { suspended = true; }, () => { admin = false; }]) {
    change();
    await assert.rejects(requireEvaluationGrantTarget(client, target), EvaluationGrantTargetError);
    workspace = dossier = verified = admin = true; suspended = false;
  }
  await assert.rejects(requireEvaluationGrantTarget(client, { ...target, recipientUserId: "other" }), EvaluationGrantTargetError);
  admin = false; evaluator = true;
  await requireEvaluationGrantTarget(client, target);
  admin = true; evaluator = false;
  const originalTransaction = prisma.$transaction;
  prisma.$transaction = (async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) as unknown as typeof prisma.$transaction;
  try {
    const request = { userId: "owner", collectionId: "collection", operationKey: "operation", payload: terraqoAccessGrantCreateSchema.parse(explicit) };
    const first = await createCollectionGrant(request);
    assert.equal(first.grant.evaluationDossierId, "dossier");
    assert.ok(first.invitationToken);
    const replay = await createCollectionGrant(request);
    assert.equal(replay.replayed, true); assert.equal(replay.invitationToken, null); assert.equal(writes, 2);
    await assert.rejects(createCollectionGrant({ ...request, payload: { ...request.payload, evaluationDossierId: "other" } }), /reintento/);
    verified = false;
    await assert.rejects(createCollectionGrant(request), /autorización vigente/);
    assert.equal(writes, 2, "Denied/replayed grants cannot create new records.");
  } finally { prisma.$transaction = originalTransaction; }
  console.log("Evaluation grant issuance: schema, legacy hashes, target authority, immutable binding and replay checks passed.");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
