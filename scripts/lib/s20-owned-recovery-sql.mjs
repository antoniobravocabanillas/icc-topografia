import assert from 'node:assert/strict';
import { verifyRecoveryManifest } from './s20-recovery-manifest.mjs';

export const reviewedS20Digest = 'e64d9b14e8b4262e4f4e637cf66a5535ebed0db191a63a4e05dbc184266eb025';
const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
const order = ['TerraqoCertificateDisclosureEvent','TerraqoCertificateDisclosure','TerraqoCollaborationCertificate',
  'TerraqoClosureReference','TerraqoClosureRevision','TerraqoCollaborationClosure','TerraqoCollaborationAcceptance',
  'TerraqoCollaborationProposal','TerraqoCollaboration','TerraqoConversationRequest','TerraqoConversationContext',
  'TerraqoConversationParticipant','TerraqoConversation','TerraqoEvaluationSource','TerraqoEvaluationDossier',
  'TerraqoNeedRequirement','TerraqoWorkNeedRevision','TerraqoWorkNeed','TerraqoAccessGrant','TerraqoPublicProjection',
  'TerraqoShareCollectionItem','TerraqoShareCollection','TerraqoWorkCaseRecord','TerraqoWorkCase','TerraqoWorklogMedia',
  'TerraqoWorklogRevision','TerraqoWorklogEntry','TerraqoProfessionalProfile','TerraqoWorkspaceModule',
  'TerraqoWorkspaceMember','TerraqoWorkspace','User'];

/** Offline construction only. Execution must remain inside the isolated staging
 * runtime's SERIALIZABLE transaction, first with rollback and then readback.
 */
export function buildS20OwnedRecoverySql(sealed) {
  assert.equal(sealed.digest, reviewedS20Digest, 'Unreviewed snapshot');
  const m = verifyRecoveryManifest(sealed);
  assert.equal(m.project, 'mghdpciewbsowjrjwmwk');
  assert.equal(m.run, 'cb787730-323a-42c4-b6db-16ce7d6c0d64');
  assert.deepEqual(m.external, []);
  const nonempty = m.inventory.filter(t => t.rows.length);
  assert.equal(nonempty.reduce((n,t) => n+t.rows.length,0),44);
  for (const t of nonempty) {
    assert.deepEqual(t.primaryKey, ['id']);
    assert.ok(order.includes(t.table.replace(/^icc\."|"$/g,'')));
  }
  const rows = name => m.inventory.find(t => t.table === `icc."${name}"`)?.rows ?? [];
  const sessionIdentifiers = rows('User').map(r=>literal('web-cv-session:'+r.refs.id)).join(',');
  const usageOwners = [...rows('User').map(r=>literal('user:'+r.refs.id)),
    ...rows('TerraqoWorkspace').map(r=>literal('workspace:'+r.refs.id))].join(',');
  const predicate = name => rows(name).length ? `id IN (${rows(name).map(r => literal(r.refs.id)).join(',')})` : 'FALSE';
  const observed = nonempty.map(t => `SELECT ${literal(t.table)} AS "table",jsonb_build_array(id) AS "primaryKey",md5(to_jsonb(t)::text) AS fingerprint FROM ${t.table} t WHERE ${predicate(t.table.replace(/^icc\."|"$/g,''))}`);
  observed.push(`SELECT 'session-token' AS "table",jsonb_build_array(identifier,md5(to_jsonb(t)::text)) AS "primaryKey",md5(to_jsonb(t)::text) AS fingerprint FROM icc."VerificationToken" t WHERE identifier IN (${sessionIdentifiers})`);
  observed.push(`SELECT 'usage-bucket' AS "table",jsonb_build_array(id) AS "primaryKey",md5(to_jsonb(t)::text) AS fingerprint FROM icc."TerraqoUsageBucket" t WHERE "ownerKey" IN (${usageOwners})`);
  const expected = nonempty.flatMap(t => t.rows.map(r=>({table:t.table,primaryKey:[r.refs.id],fingerprint:r.fingerprint})));
  expected.push(...m.sessionTokens.map(t=>({table:'session-token',primaryKey:[t.identifier,t.fingerprint],fingerprint:t.fingerprint})));
  const inverseContextGuard = `DO $inverse_contexts$ BEGIN
 IF EXISTS(SELECT 1 FROM icc."TerraqoConversationContext" WHERE NOT (${predicate('TerraqoConversationContext')})
 AND "referenceId" IN (${nonempty.flatMap(t=>t.rows.map(r=>literal(r.refs.id))).join(',')}))
 THEN RAISE EXCEPTION 'External logical reference'; END IF;
 IF EXISTS(SELECT 1 FROM icc."TerraqoUsageBucket" WHERE "ownerKey" IN (${usageOwners}))
 THEN RAISE EXCEPTION 'Unreviewed usage bucket'; END IF;
END $inverse_contexts$;`;
  const graphGuard = `DO $graph$
DECLARE m jsonb := ${literal(JSON.stringify(m.inventory))}::jsonb; fk record; parent_entry jsonb; child_entry jsonb; parent_row jsonb; pair record; match_json jsonb; extra boolean;
BEGIN
 FOR fk IN SELECT c.conrelid,c.confrelid,c.conkey,c.confkey FROM pg_constraint c WHERE c.contype='f' AND c.confrelid IN (SELECT (v->>'table')::regclass FROM jsonb_array_elements(m) v WHERE jsonb_array_length(v->'rows')>0) LOOP
  SELECT v INTO parent_entry FROM jsonb_array_elements(m) v WHERE (v->>'table')::regclass=fk.confrelid;
  SELECT v INTO child_entry FROM jsonb_array_elements(m) v WHERE (v->>'table')::regclass=fk.conrelid;
  IF child_entry IS NULL THEN RAISE EXCEPTION 'Unreviewed dependent table'; END IF;
  FOR parent_row IN SELECT v->'refs' FROM jsonb_array_elements(parent_entry->'rows') v LOOP
   match_json := '{}'::jsonb;
   FOR pair IN SELECT a.attname AS child,b.attname AS parent FROM unnest(fk.conkey,fk.confkey) k(c,p) JOIN pg_attribute a ON a.attrelid=fk.conrelid AND a.attnum=k.c JOIN pg_attribute b ON b.attrelid=fk.confrelid AND b.attnum=k.p LOOP
    IF NOT parent_row ? pair.parent THEN RAISE EXCEPTION 'Unreviewed foreign key'; END IF;
    match_json := match_json || jsonb_build_object(pair.child,parent_row->pair.parent);
   END LOOP;
   EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s t WHERE to_jsonb(t) @> $1 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements($2) e WHERE to_jsonb(t) @> (e->''refs'')))',fk.conrelid::regclass) INTO extra USING match_json,coalesce(child_entry->'rows','[]'::jsonb);
   IF extra THEN RAISE EXCEPTION 'Unexpected dependent record'; END IF;
  END LOOP;
 END LOOP;
END $graph$;
${inverseContextGuard}`;
  const guards = `SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='40s';
${[...new Set([...m.inventory.map(t=>t.table),'icc."VerificationToken"'])].sort().map(t=>`LOCK TABLE ${t} IN SHARE ROW EXCLUSIVE MODE;`).join('\n')}
DO $identity$ BEGIN
 IF current_user<>'terraqo_staging_runtime' OR current_database()<>'postgres' OR current_setting('transaction_isolation')<>'serializable' THEN RAISE EXCEPTION 'Wrong recovery transaction'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls OR rolcreaterole)) THEN RAISE EXCEPTION 'Unsafe recovery role'; END IF;
END $identity$;
DO $snapshot$ DECLARE found_count int; BEGIN
${nonempty.flatMap(t=>t.rows.map(r=>`SELECT count(*) INTO found_count FROM ${t.table} t WHERE id=${literal(r.refs.id)} AND md5(to_jsonb(t)::text)=${literal(r.fingerprint)}; IF found_count<>1 THEN RAISE EXCEPTION 'Snapshot changed'; END IF;`)).join('\n')}
 IF NOT EXISTS(SELECT 1 FROM icc."TerraqoCollaboration" WHERE ${predicate('TerraqoCollaboration')} AND status='CLOSED' AND "updatedAt"<now()-interval '10 minutes') THEN RAISE EXCEPTION 'Collaboration changed or active'; END IF;
 IF (SELECT count(*) FROM icc."VerificationToken" t WHERE identifier IN (${sessionIdentifiers}))<>${m.sessionTokens.length} THEN RAISE EXCEPTION 'Session set changed'; END IF;
 IF EXISTS(SELECT 1 FROM icc."TerraqoUsageBucket" WHERE "ownerKey" IN (${usageOwners})) THEN RAISE EXCEPTION 'Unreviewed usage bucket'; END IF;
${m.sessionTokens.map(t=>`IF NOT EXISTS(SELECT 1 FROM icc."VerificationToken" t WHERE identifier=${literal(t.identifier)} AND md5(to_jsonb(t)::text)=${literal(t.fingerprint)}) THEN RAISE EXCEPTION 'Session changed'; END IF;`).join('\n')}
END $snapshot$;
DO $semantics$ BEGIN
 IF EXISTS(SELECT 1 FROM icc."TerraqoConversationContext" WHERE ${predicate('TerraqoConversationContext')} AND NOT (
  (kind='EVALUATION' AND "referenceId" IN (${rows('TerraqoEvaluationDossier').map(r=>literal(r.refs.id)).join(',') || 'NULL'})) OR
  (kind='PROPOSAL' AND "referenceId" IN (${rows('TerraqoCollaborationProposal').map(r=>literal(r.refs.id)).join(',') || 'NULL'})) OR
  (kind='CLOSURE' AND "referenceId" IN (${rows('TerraqoClosureRevision').map(r=>literal(r.refs.id)).join(',') || 'NULL'}))
 )) THEN RAISE EXCEPTION 'Unexpected conversation context'; END IF;
END $semantics$;
${graphGuard}`;
  const mutations = [];
  for (const name of order) {
    if (!rows(name).length) continue;
    if (name === 'TerraqoClosureRevision') mutations.push(`UPDATE icc."TerraqoCollaborationClosure" SET "currentRevisionId"=NULL WHERE ${predicate('TerraqoCollaborationClosure')};`);
    if (name === 'TerraqoNeedRequirement') mutations.push(`UPDATE icc."TerraqoWorkNeed" SET "currentRevisionId"=NULL WHERE ${predicate('TerraqoWorkNeed')};`);
    if (name === 'TerraqoWorklogMedia') mutations.push(`UPDATE icc."TerraqoWorklogEntry" SET "currentRevisionId"=NULL WHERE ${predicate('TerraqoWorklogEntry')};`);
    mutations.push(`DELETE FROM icc."${name}" WHERE ${predicate(name)};`);
  }
  mutations.push(...m.sessionTokens.map(t=>`DELETE FROM icc."VerificationToken" t WHERE identifier=${literal(t.identifier)} AND md5(to_jsonb(t)::text)=${literal(t.fingerprint)};`));
  return { guards, mutations:mutations.join('\n'), graphGuard, observedSql:observed.join('\nUNION ALL\n'), expected };
}
