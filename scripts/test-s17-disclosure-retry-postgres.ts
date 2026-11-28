import assert from "node:assert/strict";
import type { Prisma as PrismaTypes } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { confirmedLocalDisposableDatabaseUrl } from "./lib/confirmed-local-disposable-database";

let phase = "identity";
let checks = 0;
const pass = (label: string) => { checks++; console.log(`PASS ${label}`); };

async function main() {
  const connection = confirmedLocalDisposableDatabaseUrl({ value: process.env.DATABASE_URL,
    expected: process.env.S17_DISCLOSURE_TEST_DATABASE, valueVariable: "DATABASE_URL", expectedVariable: "S17_DISCLOSURE_TEST_DATABASE" });
  const url = new URL(connection);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.username, "s17_disclosure_retry_test");
  assert.equal(process.env.S17_DISCLOSURE_TEST_DATABASE, "s17_disclosure_retry_test");
  assert.equal(process.env.S17_DISCLOSURE_TEST_SYNTHETIC, "confirmed");
  assert.equal(process.env.DIRECT_URL, connection);
  assert.ok(process.env.S17_DISCLOSURE_TEST_DATA_DIRECTORY);
  const { PrismaClient, Prisma } = await import("@prisma/client");
  const observer = new PrismaClient({ datasourceUrl: connection, log: [] });
  let runtime: typeof import("../lib/prisma")["prisma"] | undefined;
  const owner = randomUUID(), professional = randomUUID(), outsider = randomUUID(), workspaceId = randomUUID();
  const identity = async () => {
    assert.deepEqual(await observer.$queryRaw`SELECT current_database() AS db, current_user AS role,
      host(inet_server_addr()) AS host, inet_server_port() AS port,
      current_setting('data_directory') AS data, current_setting('listen_addresses') AS listeners`, [{
      db: "s17_disclosure_retry_test", role: "s17_disclosure_retry_test", host: "127.0.0.1", port: Number(url.port),
      data: process.env.S17_DISCLOSURE_TEST_DATA_DIRECTORY, listeners: "127.0.0.1",
    }]);
  };
  const guards = async () => {
    const rows = await observer.$queryRaw<{ name: string; enabled: string }[]>`SELECT tgname AS name, tgenabled::text AS enabled
      FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='icc' AND (tgname LIKE 's17_%' OR tgname LIKE 'certificate_disclosure%') AND NOT tgisinternal ORDER BY tgname`;
    assert.deepEqual(rows, ["certificate_disclosure_event_guard", "certificate_disclosure_event_immutable", "certificate_disclosure_immutable", "s17_acceptance_guard", "s17_certificate_guard", "s17_closure_parent_guard",
      "s17_closure_revision_guard", "s17_collaboration_parties_guard", "s17_proposal_payload_guard"]
      .map(name => ({ name, enabled: "O" })));
  };
  try {
    await identity();
    await guards();
    const tables = await observer.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='icc' ORDER BY tablename`;
    assert.ok(tables.length > 0);
    const ident = (name: string) => { assert.match(name, /^[A-Za-z_][A-Za-z0-9_]*$/); return `"${name}"`; };
    // One SQL statement gives a consistent independent snapshot of EVERY table,
    // including context/idempotency rows, not just the expected closure fields.
    const snapshot = () => observer.$queryRawUnsafe<{ name: string; rows: unknown[] }[]>(tables.map(({ tablename }) =>
      `SELECT '${tablename}' AS name, COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]'::jsonb) AS rows FROM icc.${ident(tablename)} t`
    ).join(" UNION ALL "));
    const zeros = async () => {
      assert.deepEqual((await snapshot()).filter(row => row.rows.length), []);
      await guards();
    };
    await zeros();
    pass(`identity verified; ${tables.length} empty tables; all nine SQL guards enabled`);
    const { prisma } = await import("../lib/prisma");
    runtime = prisma;
    const { saveClosureDraft, submitClosure, decideClosure } = await import("../lib/terraqo/closure");
    process.env.TERRAQO_CERTIFICATE_DISCLOSURE_V1 = "true";
    process.env.TERRAQO_COLLABORATION_V1 = "true";
    process.env.TERRAQO_CLOSURE_V1 = "true";
    process.env.TERRAQO_B5_PILOT_WORKSPACE_IDS = workspaceId;
    const { createCertificateDisclosure, decideCertificateDisclosure, readCertificateDisclosure } = await import("../lib/terraqo/certificate-disclosure");
    const { terraqoClosureDraftSchema } = await import("../lib/validations/terraqo");
    const unchanged = async (label: string, action: () => Promise<unknown>, status?: number) => {
      phase = label;
      const before = await snapshot();
      if (status !== undefined) await assert.rejects(action, { status });
      else await action();
      assert.deepEqual(await snapshot(), before, `${label}: mutation across independent full-database snapshot`);
      await guards();
      pass(`${label}: ${status ?? "replay"}, no mutations`);
    };
    const seed = async (omit?: "WORKSPACE" | "PROFESSIONAL") => prisma.$transaction(async tx => {
      const past = new Date("2026-01-01T00:00:00.000Z");
      const conversation = await tx.terraqoConversation.create({ data: { workspaceId, createdById: owner } });
      const collaboration = await tx.terraqoCollaboration.create({ data: {
        workspaceId, conversationId: conversation.id, professionalUserId: professional,
        status: "ACCEPTED", acceptedRevisionNo: 1, acceptedAt: past,
      } });
      const proposal = await tx.terraqoCollaborationProposal.create({ data: {
        collaborationId: collaboration.id, revisionNo: 1, scope: "SCOPE_A synthetic accepted scope", roleTitle: "Role A",
        deliverables: ["Scope A plan"], status: "ACCEPTED", createdById: owner, decidedById: professional,
        decidedAt: past, operationKey: randomUUID(), operationFingerprint: "synthetic-fixture",
        acceptances: { create: (["WORKSPACE", "PROFESSIONAL"] as const).filter(party => party !== omit)
          .map(party => ({ party, actorId: party === "WORKSPACE" ? owner : professional, acceptedAt: past })) },
      } });
      const save = { userId: owner, workspaceId, collaborationId: collaboration.id, operationKey: randomUUID(),
        payload: terraqoClosureDraftSchema.parse({ contribution: "Contribution reviewed under scope A", deliverables: ["Closure plan"],
          result: "Synthetic result", authorizedExcerpt: "Private synthetic excerpt", referenceRevisionIds: [],
          expectedVersion: null, expectedAcceptedProposalId: proposal.id }) };
      return { collaboration, proposal, save };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    try {
      phase = "seed synthetic identities";
      await prisma.$transaction(async tx => {
        await tx.user.createMany({ data: [owner, professional, outsider].map(id => ({ id, name: `Synthetic ${id}`, email: `${id}@s17-retry.invalid`, emailVerified: new Date() })) });
        await tx.terraqoWorkspace.create({ data: { id: workspaceId, name: "S17 bound synthetic", slug: workspaceId, ownerUserId: owner } });
        await tx.terraqoWorkspaceModule.create({ data: { workspaceId, code: "PROFESSIONAL_MESSAGING", active: true } });
        await tx.terraqoWorkspaceMember.create({ data: { workspaceId, userId: owner, role: "OWNER" } });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      const f = await seed();
      const draft = await saveClosureDraft(f.save);
      await submitClosure({ userId: owner, workspaceId, collaborationId: f.collaboration.id, operationKey: randomUUID(), payload: { expectedRevisionNo: 1 } });
      await decideClosure({ userId: professional, closureId: draft.id, operationKey: randomUUID(), payload: { action: "ACCEPT", expectedRevisionNo: 1 } });
      const company = { userId: owner, workspaceId, collaborationId: f.collaboration.id, view: "workspace" as const };
      const pro = { userId: professional, collaborationId: f.collaboration.id, view: "professional" as const };
      const disclosure = await createCertificateDisclosure({ ...pro, operationKey: randomUUID(), payload: { destination: "PUBLIC", fields: ["scope"] } });
      const companyApproval = { ...company, disclosureId: disclosure.id, operationKey: randomUUID(), payload: { action: "APPROVE", expectedDigest: disclosure.digest } };
      await decideCertificateDisclosure(companyApproval);
      const decision = { ...pro, disclosureId: disclosure.id, operationKey: randomUUID(), payload: { action: "APPROVE", expectedDigest: disclosure.digest } };
      const race = async (input: typeof decision, updateParent: boolean, contender = input) => {
        phase = updateParent ? "APPROVE race with concurrent parent update" : "identical APPROVE race";
        let release!: () => void, acquired!: () => void;
        const held = new Promise<void>(resolve => { acquired = resolve; });
        const unblock = new Promise<void>(resolve => { release = resolve; });
        const gate = observer.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM icc."TerraqoCollaboration" WHERE id=${f.collaboration.id} FOR UPDATE`;
          acquired();
          await unblock;
          if (updateParent) await tx.terraqoCollaboration.update({ where: { id: f.collaboration.id }, data: { version: { increment: 1 } } });
        }, { isolationLevel: "Serializable", timeout: 15_000 });
        const writers: Promise<PromiseSettledResult<Awaited<ReturnType<typeof decideCertificateDisclosure>>>>[] = [];
        let observationError: unknown;
        try {
          await Promise.race([held, gate.then(() => { throw new Error("Gate ended before acquisition"); })]);
          for (const request of [input, contender]) writers.push(decideCertificateDisclosure(request).then(
            value => ({ status: "fulfilled" as const, value }), reason => ({ status: "rejected" as const, reason })));
          const deadline = Date.now() + 4_000;
          for (;;) {
            const [waiting] = await observer.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS count FROM pg_stat_activity
              WHERE datname=current_database() AND wait_event_type='Lock'
              AND query LIKE '%TerraqoCollaboration%' AND query LIKE '%FOR UPDATE%'`;
            if (waiting.count >= 2) break;
            assert.ok(Date.now() < deadline, "Both actual APPROVE services must wait on parent locks");
            await new Promise(resolve => setTimeout(resolve, 10));
          }
        } catch (error) { observationError = error; }
        finally { release(); try { await gate; } catch (error) { observationError ??= error; } }
        const outcomes = await Promise.all(writers);
        console.log("CONCURRENCY", JSON.stringify(outcomes.map(o => o.status === "fulfilled" ? { status: o.status, disclosureStatus: o.value.status } : { status: o.status, code: o.reason.code, meta: o.reason.meta })));
        if (observationError) throw observationError;
        if (contender !== input) {
          assert.equal(outcomes.filter(o => o.status === "fulfilled").length, 1);
          const rejected = outcomes.find(o => o.status === "rejected");
          assert.ok(rejected?.status === "rejected");
          assert.equal(rejected.reason.status, 409);
          assert.equal(await observer.terraqoCertificateDisclosureEvent.count({ where: { actorId: professional, operationKey: input.operationKey } }), 1);
          pass("concurrent same-key APPROVE/REVOKE: one commit, one domain 409, one event");
          return;
        }
        const values = outcomes.map(o => { if (o.status === "rejected") throw o.reason; return o.value; });
        assert.equal(values.length, 2);
        assert.deepEqual(values[0], values[1]);
        assert.equal(values[0].status, "ACTIVE");
        assert.equal(await observer.terraqoCertificateDisclosureEvent.count({ where: { actorId: professional, operationKey: input.operationKey } }), 1);
        pass(`${phase}: both return ACTIVE with exactly one event`);
      };
      await race(decision, false);
      const second = await createCertificateDisclosure({ ...pro, operationKey: randomUUID(), payload: { destination: "PUBLIC", fields: ["result"] } });
      await decideCertificateDisclosure({ ...company, disclosureId: second.id, operationKey: randomUUID(), payload: { action: "APPROVE", expectedDigest: second.digest } });
      await race({ ...decision, disclosureId: second.id, operationKey: randomUUID(), payload: { action: "APPROVE", expectedDigest: second.digest } }, true);
      const competing = await createCertificateDisclosure({ ...pro, operationKey: randomUUID(), payload: { destination: "PUBLIC", fields: ["scope"] } });
      const competingApprove = { ...decision, disclosureId: competing.id, operationKey: randomUUID(), payload: { action: "APPROVE", expectedDigest: competing.digest } };
      await race(competingApprove, false, { ...competingApprove, payload: { ...competingApprove.payload, action: "REVOKE" } });
      await unchanged("changed payload same key conflicts", () => decideCertificateDisclosure({ ...decision, payload: { ...decision.payload, action: "REVOKE" } }), 409);
      assert.ok(await readCertificateDisclosure({ disclosureId: disclosure.id }));
      // Fault injection still executes the real service body and a real PostgreSQL
      // error inside its transaction. Never fabricate a Prisma error or commit a
      // failed attempt. The wrapper is restored before fixture cleanup.
      const withSqlAbort = async (
        sqlstates: string[], action: () => Promise<unknown>,
        afterRollback?: (attempt: number) => Promise<void>,
      ) => {
        const original = prisma.$transaction;
        const execute = original.bind(prisma);
        let attempts = 0;
        const txids: string[] = [];
        const errors: { code?: string; meta?: { code?: string } }[] = [];
        prisma.$transaction = (async (
          work: (tx: PrismaTypes.TransactionClient) => Promise<unknown>,
          options?: { isolationLevel?: PrismaTypes.TransactionIsolationLevel; maxWait?: number; timeout?: number },
        ) => {
          attempts++;
          assert.equal(options?.isolationLevel, "Serializable");
          assert.equal(options?.maxWait, 10000);
          assert.equal(options?.timeout, 20000);
          try {
            return await execute(async tx => {
              const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT txid_current()::text AS id`;
              txids.push(row.id);
              const result = await work(tx);
              const state = sqlstates[attempts - 1];
              if (state) {
                assert.ok(["40001", "40P01", "23514", "42P01"].includes(state));
                await tx.$executeRawUnsafe(`DO $$ BEGIN RAISE EXCEPTION 'local retry probe' USING ERRCODE='${state}'; END $$`);
              }
              return result;
            }, options);
          } catch (error) {
            errors.push(error as typeof errors[number]);
            await afterRollback?.(attempts);
            throw error;
          }
        }) as typeof prisma.$transaction;
        try { await action(); }
        finally { prisma.$transaction = original; }
        assert.equal(new Set(txids).size, attempts, "Each retry must use a new transaction");
        return { attempts, errors };
      };
      const retryRow = await createCertificateDisclosure({ ...pro, operationKey: randomUUID(), payload: { destination: "PUBLIC", fields: ["scope"] } });
      const retryDecision = { ...decision, disclosureId: retryRow.id, operationKey: randomUUID(), payload: { action: "APPROVE", expectedDigest: retryRow.digest } };
      for (const state of ["40001", "40P01"]) {
        phase = `real raw ${state} exhaustion`;
        const before = await snapshot();
        const result = await withSqlAbort([state, state, state], () => assert.rejects(() => decideCertificateDisclosure(retryDecision), { status: 409 }));
        assert.equal(result.attempts, 3);
        assert.deepEqual(result.errors.map(e => [e.code, e.meta?.code]), Array.from({ length: 3 }, () => ["P2010", state]));
        assert.deepEqual(await snapshot(), before, "All service writes must roll back on exhaustion");
        pass(`${state}: exactly three real transactions, domain 409, zero persisted writes`);
      }
      for (const state of ["23514", "42P01"]) {
        const before = await snapshot();
        const result = await withSqlAbort([state], () => assert.rejects(() => decideCertificateDisclosure(retryDecision),
          (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" && error.meta?.code === state));
        assert.equal(result.attempts, 1);
        assert.deepEqual(await snapshot(), before);
        pass(`unrecognized P2010/${state}: propagated once, entire service write rolled back`);
      }
      const recovered = await withSqlAbort(["40001", "40P01"], () => decideCertificateDisclosure(retryDecision));
      assert.equal(recovered.attempts, 3);
      assert.equal(await observer.terraqoCertificateDisclosureEvent.count({ where: { actorId: professional, operationKey: retryDecision.operationKey } }), 1);
      pass("two real raw aborts then success: new transactions, exactly one committed event");
      await unchanged("recovered exact replay", () => decideCertificateDisclosure(retryDecision));
      await unchanged("recovered same-key different payload", () => decideCertificateDisclosure({ ...retryDecision, payload: { ...retryDecision.payload, action: "REVOKE" } }), 409);

      const ownerDecision = { ...retryDecision, ...company, operationKey: randomUUID() };
      const beforeRevocation = await snapshot();
      const originalMember = await observer.terraqoWorkspaceMember.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId, userId: owner } } });
      const revoked = await withSqlAbort(["40001"], () => assert.rejects(() => decideCertificateDisclosure(ownerDecision), { status: 404 }), async attempt => {
        if (attempt === 1) await observer.terraqoWorkspaceMember.update({ where: { workspaceId_userId: { workspaceId, userId: owner } }, data: { active: false } });
      });
      assert.equal(revoked.attempts, 2);
      assert.equal(await observer.terraqoCertificateDisclosureEvent.count({ where: { actorId: owner, operationKey: ownerDecision.operationKey } }), 0);
      assert.equal(await readCertificateDisclosure({ disclosureId: disclosure.id }), null);
      await unchanged("existing receipt cannot bypass revoked membership", () => decideCertificateDisclosure(companyApproval), 404);
      await observer.terraqoWorkspaceMember.update({ where: { workspaceId_userId: { workspaceId, userId: owner } }, data: { active: true, updatedAt: originalMember.updatedAt } });
      assert.deepEqual(await snapshot(), beforeRevocation);
      pass("membership revoked between rolled-back attempt and retry: 404, zero approval, public read denied");

      const beforeFlag = await snapshot();
      const disabled = await withSqlAbort(["40001"], () => assert.rejects(() => decideCertificateDisclosure(ownerDecision), { status: 404 }), async () => {
        process.env.TERRAQO_CERTIFICATE_DISCLOSURE_V1 = "false";
      });
      process.env.TERRAQO_CERTIFICATE_DISCLOSURE_V1 = "true";
      assert.equal(disabled.attempts, 1);
      assert.deepEqual(await snapshot(), beforeFlag);
      pass("feature disabled between attempts: stops before opening another transaction");

    } finally {
      const failedPhase = phase;
      phase = "ordered SERIALIZABLE fixture cleanup";
      await guards();
      await prisma.$transaction(async tx => {
        const [isolation] = await tx.$queryRaw<{ isolation: string }[]>`SELECT current_setting('transaction_isolation') AS isolation`;
        assert.equal(isolation.isolation, "serializable");
        const closure = { collaboration: { workspaceId } };
        await tx.terraqoCertificateDisclosureEvent.deleteMany({ where: { disclosure: { certificate: { closure } } } });
        await tx.terraqoCertificateDisclosure.deleteMany({ where: { certificate: { closure } } });
        await tx.terraqoCollaborationCertificate.deleteMany({ where: { closure } });
        await tx.terraqoCollaborationClosure.updateMany({ where: closure, data: { currentRevisionId: null } });
        await tx.terraqoClosureReference.deleteMany({ where: { closureRevision: { closure } } });
        await tx.terraqoClosureRevision.deleteMany({ where: { closure } });
        await tx.terraqoCollaborationClosure.deleteMany({ where: closure });
        await tx.terraqoCollaborationAcceptance.deleteMany({ where: { proposal: { collaboration: { workspaceId } } } });
        await tx.terraqoCollaborationProposal.deleteMany({ where: { collaboration: { workspaceId } } });
        await tx.terraqoConversationContext.deleteMany({ where: { conversation: { workspaceId } } });
        await tx.terraqoCollaboration.deleteMany({ where: { workspaceId } });
        await tx.terraqoConversation.deleteMany({ where: { workspaceId } });
        await tx.terraqoWorkspaceModule.deleteMany({ where: { workspaceId } });
        await tx.terraqoWorkspaceMember.deleteMany({ where: { workspaceId } });
        await tx.terraqoWorkspace.deleteMany({ where: { id: workspaceId } });
        await tx.user.deleteMany({ where: { id: { in: [owner, professional, outsider] } } });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 20_000 });
      await zeros();
      pass(`ordered SERIALIZABLE cleanup committed; independent ${tables.length}-table zeros; guards still enabled`);
      phase = failedPhase;
    }
  } finally {
    await Promise.all([runtime?.$disconnect(), observer.$disconnect()]);
  }
  console.log(`RESULT ${checks} runtime integration checks passed`);
}

main().catch(error => {
  // Preserve the SQLSTATE and trigger message for the owner; never dump URL/env.
  const diagnostic = error as { code?: string; status?: number; message?: string; meta?: unknown };
  const secret = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).password : "";
  const output = JSON.stringify({ phase, code: diagnostic.code, status: diagnostic.status,
    message: diagnostic.message, meta: diagnostic.meta });
  console.error("FAIL S17 disclosure retry runtime", secret ? output.replaceAll(secret, "[redacted]") : output);
  process.exitCode = 1;
});
