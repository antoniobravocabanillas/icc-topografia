import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// Disposable local database only. No inherited database/provider credentials,
// external target arguments, repository dotenv, app/browser or Blob operations.
assert.deepEqual(process.argv.slice(2), ['--confirm=local-s20-cleanup-only']);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exec = promisify(execFile), require = createRequire(import.meta.url);
const { Client } = require('pg');
const env = { NODE_ENV: 'test', CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' };
for (const [key, value] of Object.entries(process.env))
  if (/^(path|systemroot|windir|temp|tmp|userprofile|appdata|localappdata|comspec|pathext|programfiles.*|programdata)$/i.test(key)) env[key] = value;
for (const key of Object.keys(process.env)) if (/^PG/i.test(key)) delete process.env[key];
const temporaryRoot = await realpath(os.tmpdir());
const local = await mkdtemp(path.join(temporaryRoot, 'terraqo-s20-cleanup-'));
const data = path.join(local, 'pg');
const bin = name => path.join('C:/Program Files/PostgreSQL/18/bin', name + '.exe');
const secret = randomBytes(32).toString('hex'), runtimeSecret = randomBytes(32).toString('hex');
let client, started = false;
try {
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  await writeFile(path.join(local, 'pw'), secret, { mode: 0o600 });
  await exec(bin('initdb'), ['-D', data, '-U', 's20_bootstrap', '-A', 'scram-sha-256', '--pwfile', path.join(local, 'pw'), '--encoding=UTF8', '--no-sync'],
    { cwd: local, env, windowsHide: true, timeout: 60000 });
  await rm(path.join(local, 'pw'));
  const boot = spawnSync(bin('pg_ctl'), ['-D', data, '-l', path.join(local, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start'],
    { cwd: local, env, windowsHide: true, stdio: 'ignore', timeout: 60000 });
  started = boot.status === 0 || await access(path.join(data, 'postmaster.pid')).then(() => true, () => false);
  assert.equal(boot.status, 0);
  client = new Client({ host: '127.0.0.1', port, database: 'postgres', user: 's20_bootstrap', password: secret, ssl: false });
  await client.connect();
  const identity = (await client.query("SELECT current_setting('data_directory') AS data,host(inet_server_addr()) AS host,current_setting('listen_addresses') AS listeners")).rows[0];
  assert.deepEqual(identity, { data: data.replaceAll('\\', '/'), host: '127.0.0.1', listeners: '127.0.0.1' });
  await cp(path.join(root, 'prisma/schema.prisma'), path.join(local, 'schema.prisma'));
  const ownerURL = `postgresql://s20_bootstrap:${secret}@127.0.0.1:${port}/postgres?schema=icc`;
  await exec(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate', '--schema', path.join(local, 'schema.prisma')],
    { cwd: local, env: { ...env, DATABASE_URL: ownerURL, DIRECT_URL: ownerURL }, windowsHide: true, timeout: 60000 });
  // Current schema already contains the additive columns/tables. Install the
  // actual guard definitions, never placeholder triggers, on this fresh cluster.
  for (const [file, marker] of [
    ['20261120000100_closure_accepted_proposal_provenance', 'CREATE FUNCTION icc.s17_require_serializable()'],
    ['20261120000200_certificate_disclosure_consent', '-- DISCLOSURE_GUARDS'],
  ]) {
    const sql = await readFile(path.join(root, 'prisma/migrations', file, 'migration.sql'), 'utf8');
    assert.ok(sql.includes(marker));
    await client.query('BEGIN;\n' + sql.slice(sql.indexOf(marker)));
  }
  await client.query(`CREATE TABLE icc."S20CleanupForeign" (
    id text PRIMARY KEY,"userId" text REFERENCES icc."User"(id),
    "referenceId" text,"entityId" text,"accessReferenceId" text,"ownerKey" text,"storageKey" text);
    CREATE ROLE terraqo_s22_test LOGIN PASSWORD '${runtimeSecret}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    GRANT USAGE ON SCHEMA icc TO terraqo_s22_test;
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA icc TO terraqo_s22_test;
    GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA icc TO terraqo_s22_test`);
  const url = `postgresql://terraqo_s22_test:${runtimeSecret}@127.0.0.1:${port}/postgres?schema=icc&connection_limit=4`;
  const result = await exec(process.execPath, ['--import', 'tsx', 'scripts/test-s20-partial-upload-cleanup-postgres.ts'],
    { cwd: root, env: { ...env, DATABASE_URL: url, DIRECT_URL: url, S20_CLEANUP_LOCAL: 'synthetic-only' }, windowsHide: true,
      timeout: 180000, maxBuffer: 4 * 1024 * 1024 });
  process.stdout.write(result.stdout); process.stderr.write(result.stderr);
  const tables = (await client.query("SELECT tablename FROM pg_tables WHERE schemaname='icc' ORDER BY tablename")).rows;
  for (const { tablename } of tables)
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM icc."${tablename.replaceAll('"', '""')}"`)).rows[0].n, 0, tablename);
  console.log(`PASS independent bootstrap readback: ${tables.length} empty tables; real PostgreSQL + real create service; no hosted/HTTP/Blob claim`);
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout);
  if (error.stderr) process.stderr.write(error.stderr);
  // Never print child command/env (contains generated local credentials).
  console.error('S20 cleanup local failed:', error.name, error.code ?? '', error.stdout || error.stderr ? '' : error.message);
  process.exitCode = 1;
} finally {
  await client?.end();
  if (started) await exec(bin('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { cwd: local, env, windowsHide: true, timeout: 60000 });
  const resolved = await realpath(local);
  assert.equal(path.dirname(resolved), temporaryRoot);
  assert.ok(path.basename(resolved).startsWith('terraqo-s20-cleanup-'));
  await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  assert.equal(await access(resolved).then(() => true, () => false), false);
  console.log('PASS owned disposable cluster stopped and removed');
}
