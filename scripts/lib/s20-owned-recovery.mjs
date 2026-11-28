import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { buildS20OwnedRecoverySql, reviewedS20Digest } from './s20-owned-recovery-sql.mjs';
import { classifyKnownRecoveryRows } from './s20-recovery-manifest.mjs';

export async function recoverS20OwnedStaging() {
  const mode = process.env.S20_OWNED_RECOVERY;
  assert.ok(mode === 'rehearse' || mode === 'clean');
  assert.equal(process.env.SITE_ID, '6b8c43fb-6083-450a-9b85-46a820fb6358');
  assert.equal(process.env.PLATFORM_STAGING_SUPABASE_PROJECT_REF, 'mghdpciewbsowjrjwmwk');
  assert.equal(process.env.S16_COLLABORATION_GATE, 'off');
  assert.equal(process.env.TERRAQO_TRANSACTIONAL_EMAIL_ENABLED, 'false');
  assert.equal(process.env.S20_RECOVERY_MANIFEST, reviewedS20Digest);
  if (mode === 'clean') assert.equal(process.env.S20_RECOVERY_REHEARSED, `${process.env.COMMIT_REF}:${reviewedS20Digest}`);
  const manifest = JSON.parse(await readFile(new URL('../fixtures/s20-recovery/manifest.json', import.meta.url), 'utf8'));
  const artifact = buildS20OwnedRecoverySql(manifest);
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.pathname, '/postgres');
  assert.ok((url.hostname === 'db.mghdpciewbsowjrjwmwk.supabase.co' && url.username === 'terraqo_staging_runtime') ||
    (/^aws-[0-9]+-sa-east-1\.pooler\.supabase\.com$/.test(url.hostname) && url.username === 'terraqo_staging_runtime.mghdpciewbsowjrjwmwk'));
  assert.ok([...url.searchParams.keys()].every(k=>['schema','sslmode','sslaccept','connection_limit','pool_timeout','pgbouncer'].includes(k)));
  url.search = '';
  const ca = await readFile(new URL('../fixtures/s20-recovery/supabase-ca.crt',import.meta.url),'utf8');
  const connect = async () => {
    const client = new Client({connectionString:url.toString(),ssl:{ca,rejectUnauthorized:true},connectionTimeoutMillis:15000,statement_timeout:45000});
    try {
      await client.connect();
      assert.equal(client.connection.stream.authorized,true);
      const identity=(await client.query('select current_user as role,current_database() as database')).rows[0];
      assert.deepEqual(identity,{role:'terraqo_staging_runtime',database:'postgres'});
      return client;
    } catch(error) { await client.end().catch(()=>{}); throw error; }
  };
  let failure, transaction;
  try {
    transaction=await connect();
    await transaction.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    await transaction.query(artifact.guards);
    await transaction.query(artifact.mutations);
    assert.equal((await transaction.query(artifact.observedSql)).rows.length,0,'Known rows survived');
    await transaction.query(artifact.graphGuard);
    await transaction.query(mode==='clean'?'COMMIT':'ROLLBACK');
  } catch(error) {
    failure=error;
    if(transaction)await transaction.query('ROLLBACK').catch(()=>{});
  } finally { if(transaction)await transaction.end().catch(()=>{}); }
  // Always reconcile through a new connection, including a dropped COMMIT reply.
  // Unknown/partial/changed state never triggers an automatic mutation retry.
  let independent, state='unknown';
  try {
    independent=await connect();
    await independent.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const observed=(await independent.query(artifact.observedSql)).rows;
    await independent.query(artifact.graphGuard);
    state=classifyKnownRecoveryRows(artifact.expected,observed);
    await independent.query('ROLLBACK');
  } catch { state='unknown'; }
  finally { if(independent)await independent.end().catch(()=>{}); }
  const passed=!failure && state===(mode==='clean'?'known-rows-absent':'intact');
  console.log(JSON.stringify({gate:'s20-owned-recovery',mode,passed,phase:state,code:failure?.code??(failure?'RECOVERY_FAILED':undefined)}));
  assert.ok(passed,'Recovery did not establish its expected independent state');
}
