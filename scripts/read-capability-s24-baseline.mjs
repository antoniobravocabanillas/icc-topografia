import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash, X509Certificate } from 'node:crypto';
import path from 'node:path';
import { Client } from 'pg';

const siteId = '7b506f91-79df-4df2-a8ae-c9a745b4df36';
const projectRef = 'xbgyiwsojcnxyybpupmp';
let db;
let phase = 'operator';
try {
  assert.equal(process.argv.length, 2);
  assert.ok(!process.env.NETLIFY && !process.env.CI);
  const config = JSON.parse(await readFile(path.join(process.env.APPDATA, 'netlify/Config/config.json'), 'utf8'));
  const token = config.users[config.userId]?.auth?.token;
  assert.ok(token);
  const api = async resource => {
    const response = await fetch('https://api.netlify.com/api/v1/' + resource, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    assert.equal(response.status, 200);
    return response.json();
  };
  phase = 'site';
  const site = await api('sites/' + siteId);
  assert.equal(site.name, 'terraqo-s24-isolated-20261201');
  assert.equal(site.account_id, '644eb8d7215501088f6b8153');
  const entries = await api(`accounts/${site.account_id}/env?site_id=${siteId}`);
  const env = Object.fromEntries(entries.map(row => [row.key, row.values.find(value => value.context === 'production')?.value ?? row.values.find(value => value.context === 'all')?.value]));
  assert.equal(env.PLATFORM_STAGING_SUPABASE_PROJECT_REF, projectRef);
  assert.equal(env.PLATFORM_STAGING_DATABASE_ROLE, 'terraqo_staging_runtime');
  assert.equal(env.TERRAQO_TRANSACTIONAL_EMAIL_ENABLED, 'false');
  phase = 'tls';
  const url = new URL(env.B5_GATE_DATABASE_URL);
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.pathname, '/postgres');
  assert.equal(url.searchParams.get('schema'), 'icc');
  assert.ok((url.hostname === `db.${projectRef}.supabase.co` && decodeURIComponent(url.username) === 'terraqo_staging_runtime') ||
    (url.hostname === 'aws-1-sa-east-1.pooler.supabase.com' && decodeURIComponent(url.username) === `terraqo_staging_runtime.${projectRef}`));
  assert.ok(['', '5432', '6543'].includes(url.port));
  const ca = await readFile(new URL('./fixtures/s20-recovery/supabase-ca.crt', import.meta.url), 'utf8');
  const certificate = new X509Certificate(ca);
  assert.ok(certificate.ca && Date.parse(certificate.validTo) > Date.now());
  db = new Client({ host: url.hostname, port: Number(url.port || 5432), database: 'postgres', user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password), ssl: { ca, rejectUnauthorized: true }, connectionTimeoutMillis: 15000, statement_timeout: 15000,
    application_name: 's24-capability-readonly-baseline' });
  await db.connect();
  assert.equal(db.connection.stream.authorized, true);
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  phase = 'identity';
  const identity = (await db.query(`SELECT current_user AS actor,current_database() AS database,current_setting('transaction_read_only') AS readonly,
    r.rolsuper AS superuser,r.rolbypassrls AS bypass_rls,r.rolcreaterole AS create_role,r.rolcreatedb AS create_database,n.nspowner=r.oid AS owns_schema,
    has_schema_privilege(current_user,'icc','CREATE') AS schema_create,has_database_privilege(current_user,current_database(),'CREATE') AS database_create
    FROM pg_roles r JOIN pg_namespace n ON n.nspname='icc' WHERE r.rolname=current_user`)).rows[0];
  assert.deepEqual(identity, { actor: 'terraqo_staging_runtime', database: 'postgres', readonly: 'on', superuser: false, bypass_rls: false,
    create_role: false, create_database: false, owns_schema: false, schema_create: false, database_create: false });
  const memberships = (await db.query(`SELECT r.rolname AS role,m.admin_option FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid
    WHERE m.member=(SELECT oid FROM pg_roles WHERE rolname=current_user) ORDER BY r.rolname`)).rows;
  const permissions = (await db.query(`SELECT c.relname AS table_name,c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AS owns_table,
    has_table_privilege(current_user,c.oid,'SELECT') AS can_select,has_table_privilege(current_user,c.oid,'INSERT') AS can_insert,
    has_table_privilege(current_user,c.oid,'UPDATE') AS can_update,has_table_privilege(current_user,c.oid,'DELETE') AS can_delete,
    has_table_privilege(current_user,c.oid,'TRUNCATE') AS can_truncate FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='icc' AND c.relname IN ('User','TerraqoWorkspace','TerraqoPublicationReview','TerraqoEvaluationDossier','TerraqoAnalysisJob','_prisma_migrations') ORDER BY c.relname`)).rows;
  assert.ok(permissions.every(row => !row.owns_table && !row.can_truncate));
  phase = 'baseline';
  const baseline = (await db.query(`SELECT (SELECT count(*)::int FROM icc."User") AS users,
    (SELECT count(*)::int FROM icc."TerraqoWorkspace") AS workspaces,(SELECT count(*)::int FROM icc."TerraqoWorkspaceInvitation") AS invitations,
    (SELECT count(*)::int FROM icc."TerraqoWorkspaceInvitation" WHERE role='VIEWER') AS viewer_invitations`)).rows[0];
  const baselineAllowed = (baseline.users === 0 && baseline.workspaces === 0 && baseline.invitations === 0) ||
    (baseline.users === 1 && baseline.workspaces === 1 && baseline.invitations === 1 && baseline.viewer_invitations === 1);
  const ledger = (await db.query(`SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)::int AS applied,
    count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS unfinished FROM icc._prisma_migrations`)).rows[0];
  const triggers = (await db.query(`SELECT c.relname AS table_name,t.tgname AS name,t.tgenabled AS enabled FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='icc' AND NOT t.tgisinternal
    AND c.relname IN ('TerraqoAnalysisJob','TerraqoEvaluationDossier') ORDER BY c.relname,t.tgname`)).rows;
  await db.query('ROLLBACK');
  const report = { readOnly: true, checkedAt: new Date().toISOString(), siteId, projectRef, tlsVerified: true, baselineAllowed,
    identity, memberships, permissions, baseline, ledger, triggers, effectiveSqlstateDenialsTested: false, fixturesWritten: false };
  await mkdir('output/capability-hosting', { recursive: true });
  await writeFile('output/capability-hosting/s24-baseline.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, receiptDigest: createHash('sha256').update(JSON.stringify(report)).digest('hex') }));
  assert.ok(baselineAllowed && ledger.unfinished === 0, 'Baseline or ledger rejected');
} catch (error) {
  console.error(JSON.stringify({ passed: false, readOnly: true, phase, code: typeof error.code === 'string' ? error.code : error.name }));
  process.exitCode = 1;
} finally { if (db) { await db.query('ROLLBACK').catch(() => {}); await db.end().catch(() => {}); } }
