import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { Client } from 'pg';
import { X509Certificate } from 'node:crypto';

// Read-only connectivity and identity check. Never export service credentials.
const siteId = '6b8c43fb-6083-450a-9b85-46a820fb6358';
const origin = 'https://terraqo-platform-staging.netlify.app';
let db, phase = 'arguments';
try {
  assert.equal(process.argv.length, 2);
  const require = createRequire(new URL('../node_modules/netlify-cli/package.json', import.meta.url));
  const { getAPIToken } = await import(pathToFileURL(require.resolve('@netlify/dev-utils')).href);
  const { NetlifyAPI } = await import(pathToFileURL(require.resolve('@netlify/api')).href);
  const api = new NetlifyAPI(await getAPIToken());
  phase = 'site';
  const site = await api.getSite({ site_id: siteId });
  assert.equal(site.name, 'terraqo-platform-staging'); assert.equal(site.ssl_url, origin);
  assert.equal(site.build_settings.repo_branch, 'codex/s22-evaluator-local');
  assert.equal(site.published_deploy.state, 'ready');
  const entries = await api.getEnvVars({ accountId: site.account_slug, siteId });
  const env = Object.fromEntries(entries.map(e => [e.key, e.values?.find(v => v.context === 'production')?.value ?? e.values?.find(v => v.context === 'all')?.value]));
  assert.equal(env.PLATFORM_STAGING_SUPABASE_PROJECT_REF, 'mghdpciewbsowjrjwmwk');
  assert.equal(env.PLATFORM_STAGING_DATABASE_ROLE, 'terraqo_staging_runtime');
  assert.equal(env.TERRAQO_TRANSACTIONAL_EMAIL_ENABLED, 'false');
  assert.ok(!env.RESEND_API_KEY && !env.CULQI_SECRET_KEY);
  const markerResponse = await fetch(origin + '/__terraqo_s22_candidate.json', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) });
  assert.equal(markerResponse.status, 200);
  const marker = await markerResponse.json();
  assert.equal(marker.commit, site.published_deploy.commit_ref); assert.equal(marker.deployId, site.published_deploy.id);
  phase = 'runtime-credential';
  if (!/^postgres(?:ql)?:\/\//.test(env.DATABASE_URL || '')) {
    // A provider may return metadata/redacted values. Never substitute the
    // elevated backup connection or assume missing API plaintext means outage.
    await mkdir('output/release-readback', { recursive: true });
    const receipt = { checkedAt: new Date().toISOString(), passed: false, readOnly: true,
      siteId, marker, fixturesWritten: false, blocker: 'STAGING_RUNTIME_CONNECTION_NOT_EXPOSED',
      next: 'Use an isolated provider build diagnostic with its existing restricted runtime credential.' };
    await writeFile('output/release-readback/s20-direct-preflight.json', JSON.stringify(receipt, null, 2));
    throw Object.assign(new Error('Runtime credential unavailable'), { code: receipt.blocker });
  }
  phase = 'tls';
  const url = new URL(env.DATABASE_URL);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.equal(url.searchParams.get('schema'), 'icc'); assert.equal(url.pathname, '/postgres');
  assert.ok((url.hostname === 'db.mghdpciewbsowjrjwmwk.supabase.co' && decodeURIComponent(url.username) === 'terraqo_staging_runtime') ||
    (/^aws-[0-9]+-sa-east-1\.pooler\.supabase\.com$/.test(url.hostname) && decodeURIComponent(url.username) === 'terraqo_staging_runtime.mghdpciewbsowjrjwmwk'));
  assert.ok(['', '5432', '6543'].includes(url.port));
  const ca = await readFile(new URL('../output/supabase-prod-ca-2021.crt', import.meta.url), 'utf8');
  const cert = new X509Certificate(ca); assert.ok(cert.ca);
  assert.ok(Date.now() < Date.parse(cert.validTo));
  // Individual fields prevent URL query parameters from overriding TLS verification.
  db = new Client({ host: url.hostname, port: Number(url.port || 5432), database: 'postgres',
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: { ca, rejectUnauthorized: true }, connectionTimeoutMillis: 15000, statement_timeout: 15000,
    application_name: 's20-readonly-preflight' });
  await db.connect(); assert.equal(db.connection.stream.authorized, true);
  phase = 'identity';
  await db.query('BEGIN READ ONLY');
  const identity = (await db.query(`SELECT current_user AS actor,current_database() AS database,
    current_setting('transaction_read_only') AS readonly,r.rolsuper AS superuser,r.rolbypassrls AS bypass_rls,
    n.nspowner=r.oid AS owns_schema FROM pg_roles r JOIN pg_namespace n ON n.nspname='icc' WHERE r.rolname=current_user`)).rows[0];
  assert.deepEqual(identity, { actor: 'terraqo_staging_runtime', database: 'postgres', readonly: 'on', superuser: false, bypass_rls: false, owns_schema: false });
  await db.query('ROLLBACK');
  const receipt = { checkedAt: new Date().toISOString(), passed: true, readOnly: true, tlsVerified: true,
    caFingerprint: cert.fingerprint256, siteId, marker, identity, fixturesWritten: false };
  await mkdir('output/release-readback', { recursive: true });
  await writeFile('output/release-readback/s20-direct-preflight.json', JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
} catch (error) {
  console.error(JSON.stringify({ passed: false, phase, code: typeof error.code === 'string' ? error.code : error.name }));
  process.exitCode = 1;
} finally { if (db) await db.end().catch(() => {}); }
