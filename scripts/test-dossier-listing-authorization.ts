import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { listEvaluationDossiers } from "../lib/terraqo/discovery-needs";

async function main() {
  const original = prisma.$transaction;
  let active = true;
  let account = "actor";
  let fail = false;
  let metadataReads = 0;
  let authorizationReads = 0;
  let publicReads = 0;
  let companyReads = 0;
  const source = (id: string, revision: string, fields: string[], dossierId = "dossier") => ({
    id, dossierId, accessKind: "PRIVATE_GRANT", accessReferenceId: "grant", worklogRevisionId: revision,
    accessSnapshot: { allowedFields: fields }, worklogRevision: { id: revision, title: "Private title", contentHash: "hash" },
  });
  const dossier = (id: string, sources: ReturnType<typeof source>[]) => ({
    id, sources, privateSummary: "Private conclusion", analysisStatus: "READY",
    professionalProfile: { id: "profile", liveCvEnabled: false, visibility: "PRIVATE", liveCvVisibility: "PRIVATE", user: { name: "Private identity", image: null } },
    assessments: [{ id: "assessment", sourceLinks: [{ sourceId: sources[0].id }] }],
  });
  const sources = [source("s1", "r1", ["title"]), source("s2", "r2", ["summary"]), source("stale", "old", ["title"])];
  const publicSources = [0, 1].map(index => ({ ...source(`public-${index}`, "public-revision", index ? ["summary"] : ["title"]), accessKind: "PUBLIC_CV", accessReferenceId: null }));
  const rows = [dossier("dossier", sources), dossier("wrong-dossier", [source("cross", "r1", ["title"], "wrong-dossier")]),
    { ...dossier("public-dossier", sources), sources: publicSources, assessments: [] }];
  const grant = {
    id: "grant", collectionId: "collection", evaluationDossierId: "dossier", inviteEmail: "actor@example.test", subjectUserId: null,
    expiresAt: new Date(Date.now() + 60_000), scopes: ["VIEW_COLLECTION", "USE_IN_EVALUATION_DOSSIER"],
    collection: { id: "collection", professionalProfileId: "profile", items: ["r1", "r2", "old"].map(id => ({
      revisionId: id, allowedFields: ["title", "summary"], revision: { worklog: {
        deletedAt: null, lifecycle: "PUBLISHED", currentRevisionId: id === "old" ? "new" : id,
      } },
    })) },
  };
  const tx = {
    user: { findUnique: async () => ({ role: "USER" }) },
    terraqoWorkspace: { findFirst: async () => ({ id: "workspace" }) },
    terraqoEvaluationDossier: { findMany: async () => rows, findUnique: async () => ({ workspaceId: "workspace" }) },
    terraqoWorklogRevision: { findFirst: async () => { publicReads++; return { id: "public-revision" }; } },
    terraqoAccessGrant: { findFirst: async (args: { include?: unknown }) => {
      if (args.include) authorizationReads++; else metadataReads++;
      if (fail) throw new Error("database unavailable");
      return active ? grant : null;
    } },
    terraqoShareCollectionItem: { findFirst: async () => { companyReads++; return null; } },
    $queryRaw: async (sql: Prisma.Sql) => {
      const query = sql.strings.join("?");
      if (query.includes('"TerraqoWorkspaceMember"')) return [{ active: true, role: "ADMIN" }];
      if (query.includes('"User"')) return [{ id: account }];
      return [{ id: "present" }];
    },
  };
  prisma.$transaction = (async (callback: (client: unknown) => unknown, options: Record<string, unknown>) => {
    assert.equal(options.isolationLevel, "RepeatableRead");
    assert.ok(Number(options.timeout) <= 30_000);
    return callback(tx);
  }) as typeof original;
  try {
    const result = await listEvaluationDossiers({ userId: "actor", workspaceId: "workspace" });
    assert.equal(metadataReads, 1, "Concurrent sources share the pending grant metadata read.");
    assert.equal(authorizationReads, 1, "Each grant/dossier runs full recipient and company authorization once.");
    assert.equal(companyReads, 1);
    assert.equal(publicReads, 1);
    assert.deepEqual(result[0].sources.map(item => item.id), ["s1", "s2"]);
    assert.equal(result[0].sources[0].worklogRevision.title, "Private title");
    assert.equal("title" in result[0].sources[1].worklogRevision, false, "Frozen fields remain specific to each source.");
    assert.equal(result[0].privateSummary, null, "A stale source suppresses the dossier summary.");
    assert.equal(result[1].sources.length, 0, "A grant cannot cross its dossier boundary.");
    assert.equal(result[1].assessments.length, 0);
    assert.equal("title" in result[2].sources[1].worklogRevision, false, "Memoized public rights do not broaden frozen fields.");
    account = "other-actor";
    const wrongAccount = await listEvaluationDossiers({ userId: "actor", workspaceId: "workspace" });
    assert.equal(wrongAccount[0].sources.length, 0, "A new read rechecks the verified recipient.");
    account = "actor";
    active = false;
    const revoked = await listEvaluationDossiers({ userId: "actor", workspaceId: "workspace" });
    assert.equal(revoked[0].sources.length, 0, "Revocation is rechecked in a fresh transaction.");
    active = true;
    grant.expiresAt = new Date(0);
    const expired = await listEvaluationDossiers({ userId: "actor", workspaceId: "workspace" });
    assert.equal(expired[0].sources.length, 0);
    fail = true;
    await assert.rejects(listEvaluationDossiers({ userId: "actor", workspaceId: "workspace" }), /database unavailable/);
  } finally { prisma.$transaction = original; }
  console.log("Dossier listing: bounded duplicate queries, source fields, revision freshness, dossier/recipient isolation, fresh revocation and error propagation passed.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
