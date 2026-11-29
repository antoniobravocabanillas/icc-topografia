import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { terraqoWorklogCreateSchema } from "../../lib/validations/terraqo";
import { isValidWorklogOperationKey, worklogCreateOperationFingerprint } from "../../lib/terraqo/worklog-create-operation";
import { worklogRevisionHash } from "../../lib/terraqo/worklog-revision";
import { assertCoreRows } from "./s17-core-cleanup";
import { assertBilateralPartitionFKs, type PartitionGraph } from "./s17-partition-cleanup";
import { assertS17Guards } from "./s17-partition-fixture";

type Tx = Prisma.TransactionClient;
export interface S20ExpectedMedia {
  sourceSha256: string;
  storedSha256: string;
  size: number;
  fileName: string;
  contentType: string;
}
export interface S20PartialUploadInput {
  run: string;
  owner: string;
  peer: string;
  seed: string;
  title: string;
  operationKey?: string;
  payload?: unknown;
  worklogId?: string;
  expectedMedia: readonly [S20ExpectedMedia, S20ExpectedMedia];
  mode: "complete" | "partial";
}
export interface S20CleanupMedia extends S20ExpectedMedia {
  id: string;
  worklogId: string;
  storageKey: string;
}
export type S20PartialUploadCleanupResult =
  | { status: "rehearsed"; graphDigest: string }
  | { status: "deleted"; graphDigest: string; commitAcknowledged: boolean; media: readonly S20CleanupMedia[] };

const q = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const hex = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const idPattern = /^[A-Za-z0-9_-]{1,100}$/;
const order = ["TerraqoWorklogCreateOperation", "TerraqoWorklogMedia", "TerraqoWorklogRevision",
  "TerraqoBuilderContribution", "TerraqoBuilderAccount", "TerraqoUsageBucket", "TerraqoWorklogEntry",
  "TerraqoProfessionalProfile", "User"] as const;
type LogicalColumn = { table: string; column: string };
type Fingerprint = { ordinal: number; id: string; fingerprint: string };

function normalize(input: S20PartialUploadInput) {
  // Copy before the first await: the caller cannot expand this operation while it runs.
  const f = structuredClone(input);
  assert.match(f.run, uuid);
  assert.equal(f.owner, "s20-upload-owner-" + f.run);
  assert.equal(f.peer, "s20-upload-peer-" + f.run);
  assert.equal(f.seed, "s20-upload-seed-" + f.run);
  assert.equal(f.title, "Recuperación parcial sintética " + f.run);
  assert.equal(f.operationKey === undefined, f.payload === undefined, "POST key and payload must be captured together");
  if (f.operationKey !== undefined) assert.ok(isValidWorklogOperationKey(f.operationKey));
  assert.ok(f.mode === "complete" || f.mode === "partial");
  if (f.worklogId !== undefined) { assert.match(f.worklogId, idPattern); assert.notEqual(f.worklogId, f.seed); }
  const payload = f.payload === undefined ? undefined : terraqoWorklogCreateSchema.parse(f.payload);
  if (payload) {
    assert.equal(payload.title, f.title);
    assert.equal(payload.visibility, "PRIVATE");
    assert.equal(payload.workspaceId, undefined);
    assert.equal(payload.projectId, undefined);
    assert.equal(payload.previousWorklogId, undefined);
    assert.deepEqual(payload.evidenceUrls, []);
  } else {
    assert.equal(f.mode, "partial"); assert.equal(f.worklogId, undefined);
  }
  assert.equal(f.expectedMedia.length, 2);
  assert.equal(new Set(f.expectedMedia.map(m => m.sourceSha256)).size, 2);
  for (const m of f.expectedMedia) {
    assert.match(m.sourceSha256, hex); assert.match(m.storedSha256, hex);
    assert.ok(Number.isSafeInteger(m.size) && m.size > 0);
    assert.match(m.fileName, /^[A-Za-z0-9_-]+\.(?:webp|jpg|jpeg|png)$/);
    assert.ok(["image/webp", "image/jpeg", "image/png"].includes(m.contentType));
  }
  return { ...f, payload };
}
type Fixture = ReturnType<typeof normalize>;

async function identity(tx: Tx) {
  const rows = await tx.$queryRaw<Array<{ database: string; role: string; address: string | null; port: number | null;
    superuser: boolean; bypass: boolean; owns: boolean; replication: string }>>`
    SELECT current_database() AS database,current_user::text AS role,host(inet_server_addr()) AS address,
      inet_server_port() AS port,r.rolsuper AS superuser,r.rolbypassrls AS bypass,n.nspowner=r.oid AS owns,
      current_setting('session_replication_role') AS replication
    FROM pg_roles r JOIN pg_namespace n ON n.nspname='icc' WHERE r.rolname=current_user`;
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.database, "postgres");
  assert.ok(["terraqo_staging_runtime", "terraqo_s22_test"].includes(row.role));
  assert.equal(row.superuser, false); assert.equal(row.bypass, false); assert.equal(row.owns, false);
  assert.equal(row.replication, "origin");
  return row;
}
async function logicalColumns(tx: Tx) {
  const columns = await tx.$queryRaw<LogicalColumn[]>`SELECT c.relname AS "table",a.attname AS "column"
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='icc' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN
    ('referenceId','accessReferenceId','entityId','ownerKey','storageKey','sourceKey') ORDER BY c.relname,a.attname`;
  assert.ok(columns.length, "Logical reference catalog unavailable");
  for (const column of ["referenceId", "accessReferenceId", "entityId", "ownerKey", "storageKey"])
    assert.ok(columns.some(c => c.column === column), "Incomplete logical catalog");
  return columns;
}
async function guardSnapshot(tx: Tx) {
  await assertS17Guards(tx as PrismaClient);
  // Preserve every installed guard, including native/accounting guards outside S17.
  return tx.$queryRaw<Array<{ table: string; name: string; enabled: string; definition: string; functionHash: string }>>`
    SELECT c.relname AS "table",t.tgname AS name,t.tgenabled::text AS enabled,
      pg_get_triggerdef(t.oid) AS definition,md5(pg_get_functiondef(t.tgfoid)) AS "functionHash"
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='icc' AND NOT t.tgisinternal ORDER BY c.relname,t.tgname`;
}
async function lock(tx: Tx, columns: LogicalColumn[]) {
  await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '3s'");
  await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '30s'");
  const tables = [...new Set([...order, ...columns.map(c => c.table), "ActivityLog", "VerificationToken"])].sort();
  await tx.$executeRawUnsafe(`LOCK TABLE ${tables.map(t => `icc.${q(t)}`).join(",")} IN SHARE ROW EXCLUSIVE MODE`);
}
async function inventory(tx: Tx, f: Fixture) {
  const users = [f.owner, f.peer], roots = [f.seed, ...(f.worklogId ? [f.worklogId] : [])];
  const User = await tx.user.findMany({ where: { id: { in: users } }, orderBy: { id: "asc" } });
  const TerraqoProfessionalProfile = await tx.terraqoProfessionalProfile.findMany({ where: {
    OR: [{ id: { in: users } }, { userId: { in: users } }] }, orderBy: { id: "asc" } });
  // Actor scans detect unknown roots; they NEVER authorize their deletion.
  const TerraqoWorklogEntry = await tx.terraqoWorklogEntry.findMany({ where: { OR: [
    { id: { in: roots } }, { authorId: { in: users } }, { professionalProfileId: { in: users } }] }, orderBy: { id: "asc" } });
  const worklogIds = [...new Set([...roots, ...TerraqoWorklogEntry.map(r => r.id)])];
  const TerraqoWorklogCreateOperation = await tx.terraqoWorklogCreateOperation.findMany({ where: {
    OR: [{ actorId: { in: users } }, { worklogId: { in: worklogIds } }] }, orderBy: { id: "asc" } });
  const TerraqoWorklogRevision = await tx.terraqoWorklogRevision.findMany({ where: {
    OR: [{ createdById: { in: users } }, { worklogId: { in: worklogIds } }] }, orderBy: { id: "asc" } });
  const TerraqoWorklogMedia = await tx.terraqoWorklogMedia.findMany({ where: { worklogId: { in: worklogIds } }, orderBy: { sortOrder: "asc" } });
  const TerraqoUsageBucket = await tx.terraqoUsageBucket.findMany({ where: { ownerKey: { in: users.map(id => "user:" + id) } }, orderBy: { id: "asc" } });
  const TerraqoBuilderAccount = await tx.terraqoBuilderAccount.findMany({ where: { userId: { in: users } }, orderBy: { id: "asc" } });
  const TerraqoBuilderContribution = await tx.terraqoBuilderContribution.findMany({ where: { OR: [
    { userId: { in: users } }, { sourceKey: { in: worklogIds.map(id => "worklog:" + id) } }] }, orderBy: { id: "asc" } });
  const tokens = await tx.verificationToken.findMany({ where: { identifier: { in: users.map(id => "web-cv-session:" + id) } }, orderBy: { token: "asc" } });
  return { rows: { User, TerraqoProfessionalProfile, TerraqoWorklogEntry, TerraqoWorklogCreateOperation,
    TerraqoWorklogRevision, TerraqoWorklogMedia, TerraqoUsageBucket, TerraqoBuilderAccount, TerraqoBuilderContribution }, tokens };
}
type Inventory = Awaited<ReturnType<typeof inventory>>;

function validate(f: Fixture, { rows: r, tokens }: Inventory): S20CleanupMedia[] {
  assert.ok(r.User.length === 0 || r.User.length === 2, "Non-atomic synthetic fixture");
  if (f.mode === "complete") assert.equal(r.User.length, 2);
  for (const u of r.User) {
    assert.equal(u.email, u.id + "@example.invalid"); assert.equal(u.role, "CUSTOMER");
    assert.ok(u.emailVerified);
  }
  assert.equal(r.TerraqoProfessionalProfile.length, r.User.length);
  for (const p of r.TerraqoProfessionalProfile) {
    assert.equal(p.id, p.userId); assert.ok(r.User.some(u => u.id === p.id));
    assert.equal(p.visibility, "PRIVATE"); assert.equal(p.liveCvEnabled, false);
    assert.equal(p.username, null); assert.equal(p.planTier, "FREE");
    for (const field of ["bankAccountHolder", "bankName", "bankAccountNumber", "bankCci", "yapePhone", "plinPhone"] as const)
      assert.equal(p[field], null);
  }
  assert.ok(r.TerraqoWorklogEntry.length <= 2);
  const seed = r.TerraqoWorklogEntry.find(w => w.id === f.seed);
  assert.equal(Boolean(seed), r.User.length === 2, "Atomic seed missing");
  const created = r.TerraqoWorklogEntry.filter(w => w.id !== f.seed);
  assert.ok(created.length <= 1);
  if (f.mode === "complete" || f.worklogId) assert.equal(created.length, 1);
  const w = created[0];
  if (!f.payload) assert.equal(created.length, 0, "Unobserved POST root; refuse cleanup");
  assert.equal(r.TerraqoWorklogCreateOperation.length, created.length);
  for (const op of r.TerraqoWorklogCreateOperation) {
    assert.ok(f.payload && f.operationKey);
    assert.equal(op.actorId, f.owner); assert.equal(op.operationKey, f.operationKey);
    assert.equal(op.fingerprint, worklogCreateOperationFingerprint(f.payload)); assert.equal(op.worklogId, w.id);
  }
  for (const entry of r.TerraqoWorklogEntry) {
    assert.equal(entry.authorId, f.owner); assert.equal(entry.professionalProfileId, f.owner);
    assert.equal(entry.visibility, "PRIVATE"); assert.equal(entry.lifecycle, "PUBLISHED"); assert.equal(entry.version, 1);
    for (const field of ["workspaceId", "projectId", "previousWorklogId", "deletedAt", "moderationNote"] as const)
      assert.equal(entry[field], null);
    assert.equal(entry.evidenceStatus, "DECLARED"); assert.deepEqual(entry.evidenceUrls, []);
  }
  if (seed) {
    assert.equal(seed.title, "Control sintético previo"); assert.equal(seed.summary, "Control privado para aislar la prueba de carga.");
    assert.equal(seed.currentRevisionId, null); assert.equal(seed.contentFingerprint, null);
    assert.equal(seed.tqPointsAwarded, 0); assert.equal(seed.trustScoreAwarded, 0); assert.equal(seed.qualityScore, 0);
  }
  if (w) {
    assert.ok(f.payload);
    if (f.worklogId) assert.equal(w.id, f.worklogId);
    assert.equal(w.title, f.title); assert.equal(w.summary, f.payload.summary);
    assert.equal(w.outcome, f.payload.outcome ?? null); assert.equal(w.type, f.payload.type);
    assert.deepEqual(w.skills, f.payload.skills);
    for (const field of ["locationLabel", "latitude", "longitude", "locationAccuracyMeters"] as const)
      assert.equal(w[field], f.payload[field] ?? null);
    assert.equal(w.locationCapturedAt?.toISOString() ?? null, f.payload.locationCapturedAt?.toISOString() ?? null);
    if (f.payload.workDate) assert.equal(w.occurredAt.toISOString().slice(0, 10), f.payload.workDate);
    assert.equal(w.contentFingerprint, hash(`${f.payload.title}|${f.payload.summary}|`.normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim()));
  }
  // The real create API emits exactly one v1 revision, and no share/public projection.
  assert.equal(r.TerraqoWorklogRevision.length, created.length);
  for (const rev of r.TerraqoWorklogRevision) {
    assert.ok(f.payload);
    assert.equal(rev.id, w.currentRevisionId); assert.equal(rev.worklogId, w.id);
    assert.equal(rev.createdById, f.owner); assert.equal(rev.revisionNo, 1);
    assert.equal(rev.title, w.title); assert.equal(rev.summary, w.summary); assert.equal(rev.outcome, w.outcome);
    assert.equal(rev.contributionRole, f.payload.contributionRole ?? null);
    for (const field of ["responsibilities", "methods", "tools"] as const) assert.deepEqual(rev[field], f.payload[field] ?? []);
    assert.equal(rev.contentHash, worklogRevisionHash(f.payload));
    assert.deepEqual(rev.sourceMetadata, { workContext: { occurredAt: w.occurredAt.toISOString(), locationLabel: w.locationLabel } });
  }
  assert.ok(r.TerraqoWorklogMedia.length <= 2);
  if (f.mode === "complete") assert.equal(r.TerraqoWorklogMedia.length, 2);
  const media = r.TerraqoWorklogMedia.map((m, i) => {
    assert.ok(w); assert.equal(m.worklogId, w.id); assert.equal(m.sortOrder, i);
    const expected = f.expectedMedia[i];
    assert.equal(m.sha256, expected.sourceSha256); assert.equal(m.size, expected.size);
    assert.equal(m.fileName, expected.fileName); assert.equal(m.contentType, expected.contentType);
    const prefix = `worklog-evidence/${w.id}/`;
    assert.ok(m.storageKey.startsWith(prefix));
    const suffix = m.storageKey.slice(prefix.length);
    assert.match(suffix.slice(0, 36), uuid); assert.equal(suffix.slice(36), "-" + expected.fileName);
    return { ...expected, id: m.id, worklogId: w.id, storageKey: m.storageKey };
  });
  assert.equal(new Set(media.map(m => m.storageKey)).size, media.length);
  assert.ok(r.TerraqoUsageBucket.length <= 1);
  const units = media.reduce((n, m) => n + Math.ceil(m.size / 1_000_000), 0);
  if (media.length) assert.equal(r.TerraqoUsageBucket.length, 1);
  for (const b of r.TerraqoUsageBucket) {
    assert.ok(w); assert.equal(b.ownerKey, "user:" + f.owner); assert.equal(b.period, "retained");
    assert.equal(b.metric, "storage-mb"); assert.equal(b.used, units, "Unsettled storage reservation; refuse cleanup");
  }
  // Reputation sync is best-effort, atomic, and may lag uploads. Never erase earned,
  // released or unrelated contributions. The FK scan rejects any ledger/redemption.
  assert.ok(r.TerraqoBuilderAccount.length <= 1);
  assert.equal(r.TerraqoBuilderContribution.length, r.TerraqoBuilderAccount.length);
  if (r.TerraqoBuilderAccount.length) {
    assert.ok(w);
    const a = r.TerraqoBuilderAccount[0], c = r.TerraqoBuilderContribution[0];
    assert.equal(a.userId, f.owner); assert.equal(c.userId, f.owner);
    assert.ok(w.tqPointsAwarded === 1 || (media.length > 0 && w.tqPointsAwarded === 2));
    assert.equal(w.trustScoreAwarded, w.tqPointsAwarded);
    assert.equal(a.pendingPoints, w.tqPointsAwarded); assert.equal(a.trustScore, w.trustScoreAwarded);
    for (const field of ["availablePoints", "contributionScore", "lifetimeEarned", "validationCredits"] as const) assert.equal(a[field], 0);
    for (const field of ["profileBoostUntil", "earlyAccessUntil", "premiumUntil", "rewardsFrozenUntil"] as const) assert.equal(a[field], null);
    assert.equal(a.foundingBuilder, false); assert.equal(a.foundingCompany, false);
    assert.equal(c.sourceKey, "worklog:" + w.id); assert.equal(c.workspaceId, null);
    assert.equal(c.type, "BETA_PARTICIPATION"); assert.equal(c.status, "IN_REVIEW");
    assert.equal(c.title, "Trabajo documentado: " + f.title);
    assert.equal(c.detail, "Puntaje incremental por evidencia técnica documentada.");
    assert.equal(c.requestedPoints, w.tqPointsAwarded); assert.equal(c.approvedPoints, w.tqPointsAwarded); assert.equal(c.riskScore, 0);
    assert.ok(c.availableAt);
    for (const field of ["releasedAt", "reviewerId", "reviewNote", "reviewedAt", "implementedAt"] as const) assert.equal(c[field], null);
    assert.equal(w.moderationStatus, w.tqPointsAwarded === 2 ? "COMPLETE" : "DECLARED");
    assert.equal(w.qualityScore, Math.min(100, (w.title.length >= 8 ? 15 : 5) + (w.summary.length >= 80 ? 25 : 10) +
      (w.outcome ? 15 : 0) + (w.tqPointsAwarded === 2 ? 20 : 0)));
  } else if (w) {
    assert.equal(w.tqPointsAwarded, 0); assert.equal(w.trustScoreAwarded, 0);
    assert.equal(w.qualityScore, 0); assert.equal(w.moderationStatus, "DECLARED");
  }
  assert.ok(tokens.length <= 2);
  assert.equal(new Set(tokens.map(t => t.identifier)).size, tokens.length);
  for (const token of tokens) { assert.match(token.token, hex); assert.ok(token.expires instanceof Date); }
  return media;
}

async function fingerprints(tx: Tx, graph: PartitionGraph): Promise<Fingerprint[]> {
  const entries = Object.entries(graph).sort(([a], [b]) => a.localeCompare(b));
  const sql = entries.map(([table], i) => `SELECT ${i}::int AS ordinal,id,md5(to_jsonb(t)::text) AS fingerprint FROM icc.${q(table)} t WHERE id=ANY($${i + 1}::text[])`).join(" UNION ALL ");
  return (await tx.$queryRawUnsafe<Fingerprint[]>(sql, ...entries.map(([, ids]) => ids)))
    .sort((a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id));
}
async function logical(tx: Tx, f: Fixture, graph: PartitionGraph, media: readonly S20CleanupMedia[], columns: LogicalColumn[], absent = false) {
  const keys = [...new Set([...Object.values(graph).flat(), f.owner, f.peer, f.seed, ...(f.worklogId ? [f.worklogId] : []),
    ...[f.owner, f.peer].map(id => "user:" + id), ...media.map(m => m.storageKey),
    ...(graph.TerraqoWorklogEntry ?? []).map(id => "worklog:" + id)])];
  const sql = columns.map((c, i) => `SELECT ${i}::int AS ordinal,to_jsonb(t)->>'id' AS id FROM icc.${q(c.table)} t WHERE ${q(c.column)}=ANY($1::text[])`).join(" UNION ALL ");
  for (const row of await tx.$queryRawUnsafe<Array<{ ordinal: number; id: string | null }>>(sql, keys)) {
    assert.ok(Number.isInteger(row.ordinal) && columns[row.ordinal]);
    assert.ok(!absent && row.id && graph[columns[row.ordinal].table]?.includes(row.id), "External logical reference; cleanup refused");
  }
  assert.equal(await tx.activityLog.count({ where: { actorId: { in: [f.owner, f.peer] } } }), 0);
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
async function capture(tx: Tx, f: Fixture) {
  const database = await identity(tx), columns = await logicalColumns(tx);
  await lock(tx, columns);
  const guards = await guardSnapshot(tx), observed = await inventory(tx, f), media = validate(f, observed);
  const graph: PartitionGraph = Object.fromEntries(Object.entries(observed.rows).map(([table, rows]) => [table, rows.map(r => r.id).sort()]));
  await assertCoreRows(tx, graph);
  await assertBilateralPartitionFKs(tx, graph);
  await logical(tx, f, graph, media, columns);
  return freeze({ database, columns, guards, graph, media, tokens: observed.tokens, fingerprints: await fingerprints(tx, graph) });
}
type Manifest = Awaited<ReturnType<typeof capture>>;
async function inspect(tx: Tx, f: Fixture, m: Manifest, absent = false) {
  assert.deepEqual(await identity(tx), m.database, "Cleanup database identity changed");
  assert.deepEqual(await logicalColumns(tx), m.columns, "Logical catalog changed");
  await lock(tx, m.columns);
  assert.deepEqual(await guardSnapshot(tx), m.guards, "Guard drift");
  await assertCoreRows(tx, m.graph, absent);
  await assertBilateralPartitionFKs(tx, m.graph);
  await logical(tx, f, m.graph, m.media, m.columns, absent);
  const found = await inventory(tx, f);
  if (absent) {
    assert.ok(Object.values(found.rows).every(rows => rows.length === 0), "Synthetic root/dependent survived cleanup");
    assert.equal(found.tokens.length, 0);
  } else {
    assert.deepEqual(validate(f, found), m.media, "Media manifest drift");
    assert.deepEqual(Object.fromEntries(Object.entries(found.rows).map(([table, rows]) => [table, rows.map(r => r.id).sort()])), m.graph, "Graph drift");
    assert.deepEqual(await fingerprints(tx, m.graph), m.fingerprints, "Frozen row changed");
    // Tokens lack an id column. Freeze their exact composite identity and expiry too.
    assert.ok(hash(JSON.stringify(found.tokens)) === hash(JSON.stringify(m.tokens)), "Session manifest changed");
  }
}
async function remove(tx: Tx, f: Fixture, m: Manifest) {
  await inspect(tx, f, m);
  for (const token of m.tokens) {
    const result = await tx.verificationToken.deleteMany({ where: { token: token.token, identifier: token.identifier, expires: token.expires } });
    assert.equal(result.count, 1);
  }
  if (m.graph.TerraqoWorklogEntry.length) await tx.$executeRawUnsafe(
    'UPDATE icc."TerraqoWorklogEntry" SET "currentRevisionId"=NULL WHERE id=ANY($1::text[])', m.graph.TerraqoWorklogEntry);
  for (const table of order) if (m.graph[table].length) {
    const count = await tx.$executeRawUnsafe(`DELETE FROM icc.${q(table)} WHERE id=ANY($1::text[])`, m.graph[table]);
    assert.equal(count, m.graph[table].length, "Exact delete count changed");
  }
  await inspect(tx, f, m, true);
}

/** Caller owns target authorization, fresh atomic seed and quiescing HTTP requests.
 * No environment loading, retries, guard bypass, migration, build-context or Blob I/O.
 * Pass a distinct client for the SAME guarded target. The caller owns its lifetime.
 * A lost media ACK is reconciled only against the expected two source descriptors.
 * Orphan Blobs cannot be proven by SQL and are never inferred or deleted here.
 */
export async function cleanS20PartialUpload(db: PrismaClient, input: S20PartialUploadInput,
  options: { observer: PrismaClient; commit?: boolean }): Promise<S20PartialUploadCleanupResult> {
  assert.notEqual(db, options.observer, "Independent observer client required");
  const f = normalize(input), observer = options.observer;
  const transaction = { isolationLevel: "Serializable" as const, timeout: 90_000, maxWait: 10_000 };
  const manifest = await db.$transaction(tx => capture(tx, f), transaction);
  const graphDigest = hash(JSON.stringify(manifest));
  // Verify the observer sees the same frozen rows BEFORE any real deletion.
  await observer.$transaction(tx => inspect(tx, f, manifest), transaction);
  const rollback = new Error("S20_EXPECTED_ROLLBACK");
  try {
    await db.$transaction(async tx => { await remove(tx, f, manifest); throw rollback; }, transaction);
    throw new Error("Rehearsal unexpectedly committed");
  } catch (error) { if (error !== rollback) throw error; }
  await observer.$transaction(tx => inspect(tx, f, manifest), transaction);
  if (!options.commit) return { status: "rehearsed", graphDigest };
  let commitError: unknown;
  try { await db.$transaction(tx => remove(tx, f, manifest), transaction); }
  catch (error) { commitError = error; }
  // Even a failed/unknown COMMIT gets a fresh independent absence check; never replay.
  try { await observer.$transaction(tx => inspect(tx, f, manifest, true), transaction); }
  catch (error) {
    throw new AggregateError(commitError ? [commitError, error] : [error], "S20 cleanup refused or unproven; no Blob receipt");
  }
  return { status: "deleted", graphDigest, commitAcknowledged: commitError === undefined, media: manifest.media };
}
