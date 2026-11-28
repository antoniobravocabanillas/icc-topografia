import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createServer } from 'node:net';
import { Client } from 'pg';
import { buildS20OwnedRecoverySql } from './lib/s20-owned-recovery-sql.mjs';

// Disposable local SQL harness, never application/staging credentials. Minimal
// relational fixture tests guards/rollback; hosted rehearsal tests full schema.
const temp=await mkdtemp(join(tmpdir(),'s20-recovery-pg-'));
assert.equal(dirname(temp),resolve(tmpdir()));
const bin='C:/Program Files/PostgreSQL/18/bin';
const probe=createServer(); await new Promise(r=>probe.listen(0,'127.0.0.1',r));
const port=probe.address().port; await new Promise(r=>probe.close(r));
const data=join(temp,'data');
const env={}; for(const [k,v] of Object.entries(process.env))if(/^(path|systemroot|windir|temp|tmp|userprofile|appdata|localappdata|comspec)$/i.test(k))env[k]=v;
const run=(command,args)=>execFileSync(join(bin,command+'.exe'),args,{env,windowsHide:true,stdio:'ignore',timeout:45000});
let started=false,db;
const qi=s=>'"'+s.replaceAll('"','""')+'"';
try {
 run('initdb',['-D',data,'-U','test_owner','-A','trust','--encoding=UTF8','--no-sync']);
 run('pg_ctl',['-D',data,'-l',join(temp,'pg.log'),'-o',`-h 127.0.0.1 -p ${port}`,'-w','start']); started=true;
 db=new Client({host:'127.0.0.1',port,user:'test_owner',database:'postgres'}); await db.connect();
 await db.query('CREATE SCHEMA icc; CREATE ROLE terraqo_staging_runtime');
 const manifest=JSON.parse(await readFile(new URL('./fixtures/s20-recovery/manifest.json',import.meta.url),'utf8'));
 const artifact=buildS20OwnedRecoverySql(manifest);
 for(const t of manifest.inventory) {
  const columns=[...new Set(['id',...t.rows.flatMap(r=>Object.keys(r.refs))])];
  if(t.table==='icc."TerraqoCollaboration"')columns.push('status','updatedAt');
  if(t.table==='icc."TerraqoConversationContext"')columns.push('kind','referenceId');
  if(t.table==='icc."TerraqoUsageBucket"')columns.push('ownerKey');
  await db.query(`CREATE TABLE ${t.table} (${columns.map(c=>qi(c)+' '+(c==='updatedAt'?'timestamp':'text')).join(',')},PRIMARY KEY(id))`);
  for(const row of t.rows) {
   const entries=Object.entries(row.refs);
   await db.query(`INSERT INTO ${t.table} (${entries.map(([k])=>qi(k)).join(',')}) VALUES (${entries.map((_,i)=>'$'+(i+1)).join(',')})`,entries.map(([,v])=>v));
  }
 }
 await db.query('CREATE TABLE icc."VerificationToken" (identifier text, token text)');
 for(const token of manifest.sessionTokens)await db.query('INSERT INTO icc."VerificationToken" VALUES ($1,\'synthetic\')',[token.identifier]);
 await db.query('UPDATE icc."TerraqoCollaboration" SET status=\'CLOSED\',"updatedAt"=\'2026-01-01\'');
 const id=name=>manifest.inventory.find(t=>t.table===`icc."${name}"`).rows[0].refs.id;
 const contexts=manifest.inventory.find(t=>t.table==='icc."TerraqoConversationContext"').rows;
 for(const [i,kind] of ['EVALUATION','PROPOSAL','CLOSURE'].slice(0,contexts.length).entries())await db.query('UPDATE icc."TerraqoConversationContext" SET kind=$1,"referenceId"=$2 WHERE id=$3',[kind,id(['TerraqoEvaluationDossier','TerraqoCollaborationProposal','TerraqoClosureRevision'][i]),contexts[i].refs.id]);
 await db.query('ALTER TABLE icc."TerraqoWorkspace" ADD FOREIGN KEY ("ownerUserId") REFERENCES icc."User"(id); GRANT USAGE ON SCHEMA icc TO terraqo_staging_runtime; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA icc TO terraqo_staging_runtime');
 // Replace only fixture fingerprints in the local copy: staging construction is
 // pinned to the original reviewed digest and cannot accept these test hashes.
 let guards=artifact.guards, mutations=artifact.mutations;
 for(const t of manifest.inventory)for(const row of t.rows) {
  const hash=(await db.query(`SELECT md5(to_jsonb(t)::text) AS hash FROM ${t.table} t WHERE id=$1`,[row.refs.id])).rows[0].hash;
  guards=guards.replaceAll(row.fingerprint,hash);
 }
 for(const token of manifest.sessionTokens){const hash=(await db.query('SELECT md5(to_jsonb(t)::text) AS hash FROM icc."VerificationToken" t WHERE identifier=$1',[token.identifier])).rows[0].hash;guards=guards.replaceAll(token.fingerprint,hash); mutations=mutations.replaceAll(token.fingerprint,hash);}
 await db.query('SET ROLE terraqo_staging_runtime');
 const before=(await db.query(artifact.observedSql)).rows;
 assert.equal(before.length,45);
 await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
 await db.query(guards); await db.query(mutations);
 assert.equal((await db.query(artifact.observedSql)).rows.length,0);
 await db.query(artifact.graphGuard); await db.query('ROLLBACK');
 assert.deepEqual((await db.query(artifact.observedSql)).rows,before);
 console.log('PASS real PostgreSQL: 45 rows removed transactionally and rollback preserved all');
 for(const [kind,target] of [['CLOSURE','TerraqoCollaboration'],['EVIDENCE','TerraqoCollaborationCertificate'],['USER','User']]) {
 await db.query('INSERT INTO icc."TerraqoConversationContext" (id,kind,"referenceId") VALUES (\'external-context\',$1,$2)',[kind,id(target)]);
 await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
 await assert.rejects(db.query(guards),/External logical reference/); await db.query('ROLLBACK');
 await db.query('DELETE FROM icc."TerraqoConversationContext" WHERE id=\'external-context\'');
 }
 for(const workspace of manifest.inventory.find(t=>t.table==='icc."TerraqoWorkspace"').rows) {
  await db.query('INSERT INTO icc."TerraqoUsageBucket" (id,"ownerKey") VALUES (\'unreviewed-bucket\',$1)',['workspace:'+workspace.refs.id]);
  await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  await assert.rejects(db.query(guards),/Unreviewed usage bucket/); await db.query('ROLLBACK');
  await assert.rejects(db.query(artifact.graphGuard),/Unreviewed usage bucket/);
  await db.query('DELETE FROM icc."TerraqoUsageBucket" WHERE id=\'unreviewed-bucket\'');
 }
 await db.query('UPDATE icc."User" SET id=id||\'-drift\' WHERE id=$1',[manifest.inventory.find(t=>t.table==='icc."User"').rows.find(r=>r.refs.id.endsWith('-author')).refs.id]);
 await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
 await assert.rejects(db.query(guards),/Snapshot changed/); await db.query('ROLLBACK');
 console.log('PASS real PostgreSQL: inverse logical reference and snapshot drift block cleanup');
} finally {
 if(db)await db.end();
 if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
 assert.equal(dirname(temp),resolve(tmpdir())); await rm(temp,{recursive:true,force:true});
}
