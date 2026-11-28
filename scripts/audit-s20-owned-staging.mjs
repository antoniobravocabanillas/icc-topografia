import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { sealRecoveryManifest } from './lib/s20-recovery-manifest.mjs';
import { Client } from 'pg';
import { parse } from 'dotenv';

// Read-only inventory for one interrupted synthetic run. It is NOT a deletion
// allowlist: every outward edge and trigger still requires operator review.
const run = 'cb787730-323a-42c4-b6db-16ce7d6c0d64';
const project = 'mghdpciewbsowjrjwmwk';
const workspace = 's17-partition-' + run;
const actors = [workspace+'-owner', workspace+'-author', workspace+'-outsider'];
const workspaces = [workspace, workspace+'-other'];
const q = value => '"' + value.replaceAll('"', '""') + '"';
const envPath = process.argv[2], caPath = process.argv[3], outputPath = process.argv[4];
assert.ok(envPath && caPath && outputPath, 'Expected env file, CA file and output file');
const env = parse(await readFile(envPath));
const url = new URL(env.STAGING_BACKUP_DATABASE_URL);
assert.equal(url.pathname, '/postgres');
assert.ok((url.hostname === `db.${project}.supabase.co` && url.username === 'postgres') ||
  (/^aws-[0-9]+-sa-east-1\.pooler\.supabase\.com$/.test(url.hostname) && decodeURIComponent(url.username) === `postgres.${project}`));
assert.ok([...url.searchParams.keys()].every(k => ['sslmode', 'schema', 'connection_limit', 'pool_timeout'].includes(k)));
url.search = '';
const db = new Client({ connectionString: url.toString(), ssl: { ca: await readFile(caPath, 'utf8'), rejectUnauthorized: true }, connectionTimeoutMillis: 15000 });
let connected = false;
let phase = 'connect';
try {
  await db.connect(); connected = true;
  assert.equal(db.connection.stream.authorized, true);
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await db.query("SET LOCAL statement_timeout='15s'");
  const identity = (await db.query('select current_database() as database, current_user as role, current_setting(\'transaction_read_only\') as readonly')).rows[0];
  assert.equal(identity.database, 'postgres'); assert.equal(identity.readonly, 'on');
  const owned = (await db.query('select id, email = id || \'@example.invalid\' as synthetic from icc."User" where id = ANY($1)', [actors])).rows;
  assert.equal(owned.length, 3); assert.ok(owned.every(row => row.synthetic));
  const roots = (await db.query('select id,"ownerUserId",slug from icc."TerraqoWorkspace" where id=ANY($1)', [workspaces])).rows;
  assert.equal(roots.length, 2);
  assert.ok(roots.some(row => row.id === workspaces[0] && row.ownerUserId === actors[0] && row.slug === workspace));
  assert.ok(roots.some(row => row.id === workspaces[1] && row.ownerUserId === actors[2] && row.slug === workspace+'-other'));
  const fks = (await db.query(`select c.conname as name, c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent,
    c.confdeltype as action,
    array(select a.attname::text from unnest(c.conkey) with ordinality k(n,o) join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.n order by k.o) as childkeys,
    array(select a.attname::text from unnest(c.confkey) with ordinality k(n,o) join pg_attribute a on a.attrelid=c.confrelid and a.attnum=k.n order by k.o) as parentkeys
    from pg_constraint c where c.contype='f' and (c.connamespace='icc'::regnamespace or c.confrelid in(select oid from pg_class where relnamespace='icc'::regnamespace)) order by c.conname`)).rows;
  const pk = (await db.query(`select c.conrelid::regclass::text as table,
    array(select a.attname::text from unnest(c.conkey) with ordinality k(n,o) join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.n order by k.o) as keys
    from pg_constraint c where c.contype='p' and c.connamespace='icc'::regnamespace`)).rows;
  const keys = new Map(pk.map(row => [row.table, row.keys]));
  const tables = new Map(), processed = new Map();
  async function collect(table, conditions, params) {
    phase = `collect:${table}`;
    assert.ok(keys.has(table), 'Unknown table or missing primary key');
    const columns = [...new Set([...keys.get(table), ...fks.filter(f => f.child === table).flatMap(f => f.childkeys), ...fks.filter(f => f.parent === table).flatMap(f => f.parentkeys)])].sort();
    const projection = columns.map(c => `${"'" + c.replaceAll("'", "''") + "'"},t.${q(c)}`).join(',');
    // regclass identifiers come exclusively from pg_catalog, never an argument.
    const result = await db.query(`select jsonb_build_object(${projection}) as refs, md5(to_jsonb(t)::text) as fingerprint from ${table} t where ${conditions} limit 501`, params);
    assert.ok(result.rows.length <= 500, 'Inventory row budget exceeded');
    const entries = tables.get(table) ?? new Map();
    for (const row of result.rows) entries.set(JSON.stringify(keys.get(table).map(k => row.refs[k])), row);
    tables.set(table, entries);
    assert.ok([...tables.values()].reduce((n, rows) => n + rows.size, 0) <= 2000, 'Total inventory budget exceeded');
  }
  await collect('icc."User"', 't.id = ANY($1)', [actors]);
  await collect('icc."TerraqoWorkspace"', 't.id = ANY($1)', [workspaces]);
  // Include non-FK cleanup targets explicitly. Their values remain redacted.
  const sessionTokens = (await db.query('select identifier,md5(to_jsonb(t)::text) as fingerprint from icc."VerificationToken" t where identifier=ANY($1) order by identifier, fingerprint', [actors.map(id => 'web-cv-session:' + id)])).rows;
  await collect('icc."TerraqoUsageBucket"', 't."ownerKey" = ANY($1)', [actors.map(id => 'user:' + id).concat(workspaces.map(id=>'workspace:'+id))]);
  for (let pass = 0; ; pass++) {
    assert.ok(pass < 30, 'Relationship traversal budget exceeded');
    let progressed = false;
    for (const fk of fks) {
      const parents = [...(tables.get(fk.parent)?.values() ?? [])];
      const signature = JSON.stringify(parents.map(row => fk.parentkeys.map(k => row.refs[k])));
      if (!parents.length || processed.get(fk.name) === signature) continue;
      processed.set(fk.name, signature); progressed = true;
      const params = [];
      const clauses = parents.map(row => '(' + fk.childkeys.map((col, i) => { params.push(row.refs[fk.parentkeys[i]]); return `t.${q(col)} = $${params.length}`; }).join(' AND ') + ')');
      await collect(fk.child, clauses.join(' OR '), params);
    }
    if (!progressed) break;
  }
  const external = [];
  for (const fk of fks) for (const row of tables.get(fk.child)?.values() ?? []) {
    const values = fk.childkeys.map(k => row.refs[k]);
    if (values.some(v => v === null)) continue;
    const internal = [...(tables.get(fk.parent)?.values() ?? [])].some(parent => fk.parentkeys.every((k,i) => parent.refs[k] === values[i]));
    if (!internal) external.push({ constraint: fk.name, child: fk.child, primaryKey: keys.get(fk.child).map(k => row.refs[k]), parent: fk.parent, values, deleteAction: fk.action });
  }
  const triggers = (await db.query(`select tgrelid::regclass::text as table,tgname as name,md5(pg_get_triggerdef(oid)) as fingerprint from pg_trigger where not tgisinternal and tgrelid in(select oid from pg_class where relnamespace='icc'::regnamespace) order by tgname`)).rows.filter(row => tables.has(row.table));
  const inventory = [...tables].sort(([a],[b]) => a.localeCompare(b)).map(([table, rows]) => ({ table, primaryKey: keys.get(table), rows: [...rows.values()].sort((a,b) => JSON.stringify(a.refs).localeCompare(JSON.stringify(b.refs))) }));
  const manifest = { run, project, identity, deletionAuthorized: false, inventory, sessionTokens, external, triggers };
  const sealed = sealRecoveryManifest(manifest);
  await db.query('ROLLBACK');
  await writeFile(outputPath, JSON.stringify(sealed, null, 2));
  console.log(JSON.stringify({ run, readOnly: true, tables: inventory.length, rows: inventory.reduce((n,t) => n+t.rows.length,0), externalEdges: external.length, triggers: triggers.length, digest: sealed.digest, deletionAuthorized: false }));
} catch (error) {
  if (connected) await db.query('ROLLBACK').catch(() => {});
  // Never echo driver messages, connection URLs, row values or credentials.
  console.error(JSON.stringify({ auditFailed: true, phase, code: error.code ?? error.name })); process.exitCode = 1;
} finally { await db.end(); }
