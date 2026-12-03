import assert from "node:assert/strict";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { addGrantedEvaluationSources, evaluationSourceIsAccessible } from "../lib/terraqo/discovery-needs";
import { authorizedSourceProjection } from "../lib/terraqo/evidence-analysis";

async function main() {
  const original = prisma.$transaction;
  let active = true, verified = true, memberActive = true, workspaceActive = true, archived = false;
  let grantDossier: string | null = "dossier", inviteEmail: string | null = "recipient@example.invalid", subjectUserId: string | null = null;
  let scopes = ["VIEW_COLLECTION", "USE_IN_EVALUATION_DOSSIER"];
  let allowedFields = ["summary"];
  const rows: Array<Record<string, unknown>> = [];
  const revision = { id: "revision", contentHash: "hash", title: "Private title", summary: "Authorized summary",
    outcome: null, contributionRole: null, responsibilities: [], methods: [], tools: [],
    worklog: { id: "worklog", professionalProfileId: "profile", lifecycle: "PUBLISHED", deletedAt: null,
      currentRevisionId: "revision", occurredAt: new Date("2026-01-01"), locationLabel: null, professionalProfile: { liveCvEnabled: false } } };
  const tx = {
    $queryRaw: async (sql: Prisma.Sql) => {
      const query = sql.sql;
      if (query.includes('"TerraqoAccessGrant"')) return [{ id: "grant" }];
      if (query.includes('"TerraqoWorkspaceMember"')) return [{ active: memberActive, role: "ADMIN" }];
      if (query.includes('"TerraqoWorkspace"')) return workspaceActive ? [{ id: "workspace" }] : [];
      if (query.includes('"TerraqoEvaluationDossier"')) return archived ? [] : [{ id: "dossier" }];
      if (query.includes('"User"')) return verified ? [{ id: "recipient" }] : [];
      return [];
    },
    terraqoEvaluationDossier: { findUnique: async () => ({ workspaceId: "workspace" }), update: async () => ({}) },
    terraqoAccessGrant: { findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      if (!active || (where.evaluationDossierId && (where.evaluationDossierId !== grantDossier || subjectUserId || !inviteEmail
        || !scopes.includes("USE_IN_EVALUATION_DOSSIER")))) return null;
      return { id: "grant", collectionId: "collection", evaluationDossierId: grantDossier, inviteEmail, subjectUserId,
        scopes, expiresAt: new Date(Date.now() + 86400000), collection: { id: "collection", professionalProfileId: "profile",
          items: [{ revisionId: "revision", allowedFields, includeMedia: false, mediaIds: [], revision }] } };
    } },
    terraqoShareCollectionItem: { findFirst: async ({ where }: { where: { revision?: { worklog?: unknown } } }) =>
      where.revision?.worklog ? null : { allowedFields } },
    terraqoWorklogRevision: { findFirst: async () => revision },
    terraqoEvaluationSource: {
      findMany: async ({ where }: { where: { accessSnapshot?: { equals: string } } }) => where.accessSnapshot
        ? rows.filter(row => (row.accessSnapshot as Record<string, unknown>).attachmentOperationKey === where.accessSnapshot!.equals) : rows,
      count: async () => rows.length,
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => { rows.push(...data.map((row, i) => ({ ...row, id: `source-${i}` }))); return { count: data.length }; },
    },
  } as unknown as Prisma.TransactionClient;
  const input = { userId: "recipient", dossierId: "dossier", operationKey: "attach-operation", payload: { grantId: "grant", worklogRevisionIds: ["revision"] } };
  try {
    prisma.$transaction = (async (callback: (client: Prisma.TransactionClient) => Promise<unknown>) => callback(tx)) as typeof original;
    const first = await addGrantedEvaluationSources(input);
    assert.equal(first.replayed, false);
    assert.equal(rows.length, 1);
    assert.equal((await addGrantedEvaluationSources(input)).replayed, true);
    await assert.rejects(addGrantedEvaluationSources({ ...input, dossierId: "other" }));
    await assert.rejects(addGrantedEvaluationSources({ ...input, operationKey: "different" }));
    assert.equal(rows.length, 1, "Retries and conflicts never duplicate or replace provenance");
    const source = first.sources[0];
    const read = () => evaluationSourceIsAccessible(tx, "recipient", source);
    assert.deepEqual(await read(), { allowedFields: ["summary"] });
    assert.equal(await evaluationSourceIsAccessible(tx, "other-user", source), null);
    assert.equal(await evaluationSourceIsAccessible(tx, "recipient", { ...source, dossierId: "other" }), null);
    allowedFields = ["summary", "title"];
    const projected = await authorizedSourceProjection("recipient", { ...source, evaluationSourceId: source.id, contentHash: "hash" }, tx);
    assert.deepEqual(projected?.fields, { summary: "Authorized summary" }, "Current fields cannot widen frozen disclosure");
    for (const change of ["revoked", "unverified", "suspended", "workspace", "archived", "scope"] as const) {
      active = change !== "revoked"; verified = change !== "unverified"; memberActive = change !== "suspended";
      workspaceActive = change !== "workspace"; archived = change === "archived";
      scopes = change === "scope" ? ["VIEW_COLLECTION"] : ["VIEW_COLLECTION", "USE_IN_EVALUATION_DOSSIER"];
      assert.equal(await read(), null, change);
      await assert.rejects(addGrantedEvaluationSources(input), `${change} denies even retries`);
    }
    active = verified = memberActive = workspaceActive = true; archived = false;
    grantDossier = null; scopes = ["VIEW_COLLECTION"];
    assert.equal(await read(), null, "Ordinary email viewing cannot authorize an evaluation");
    inviteEmail = null; subjectUserId = "recipient";
    assert.deepEqual(await read(), { allowedFields: ["summary"] }, "Legacy direct user grant remains usable");
    assert.equal(await evaluationSourceIsAccessible(tx, "other-user", source), null);
    console.log("PASS evaluation grants: attach/replay/conflict, exact dossier/account, frozen fields, revocation, verified mailbox, workspace/member/archive/scope loss, legacy direct grant; no network.");
  } finally { prisma.$transaction = original; }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
