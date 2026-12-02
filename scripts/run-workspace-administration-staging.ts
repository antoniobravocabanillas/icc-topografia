import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { PrismaClient } from "@prisma/client";
import { assertWorkspaceAdministrationTestTarget } from "./lib/workspace-administration-test-target";
import { migrationSourceChecksums } from "./lib/migration-source-checksums";
import { verifyHostedWorklogClips } from "./verify-hosted-worklog-clips";
import { verifyWorklogDraftConflict } from "./verify-worklog-draft-conflict";
import { verifyWorkspaceAdministration } from "./test-workspace-administration-authenticated";
import { verifyHostedPublication } from "./lib/hosted-public-acceptance";
import { admitS20Recovery } from "./lib/s20-recovery-dispatch";

const origin = "https://terraqo-s24-isolated-20261201.netlify.app";
let step = "environment";
async function main() {
  const stage = process.argv[2];
  assert.ok(stage === "prepare" || stage === "verify");
  assert.equal(process.env.NETLIFY, "true");
  assert.equal(process.env.CONTEXT, "production"); // Production context of the isolated staging site only.
  assert.equal(process.env.BRANCH, "codex/s24-isolated-20261201");
  assert.equal(process.env.TERRAQO_WORKSPACE_EVALUATORS_V1, "true");
  assert.equal(process.env.PLATFORM_STAGING_CLOUD_PHASE, "workspace-administration");
  for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) assert.ok(!existsSync(file));
  step = "target";
  assert.equal(assertWorkspaceAdministrationTestTarget(process.env, origin), "staging");
  step = "candidate";
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).trim();
  assert.equal(process.env.COMMIT_REF, commit);
  assert.equal(process.env.S22_STAGING_CANDIDATE_SHA, commit);
  assert.match(process.env.DEPLOY_ID || "", /^[a-f0-9]{24}$/);
  const s17Partition = [process.env.S17_ACCEPTANCE_PARTITION, process.env.S17_STAGING_DIAGNOSTIC_TARGET]
    .some(value => value !== undefined && value !== "off");
  if (s17Partition) {
    assert.equal(stage, "prepare", "S17 partitions are non-publishing prebuild diagnostics only");
    const { assertS17Partition } = await import("./lib/s17-partition-contract");
    assertS17Partition(process.env);
  }
  const marker = { kind: "workspace-administration", siteId: process.env.SITE_ID, commit, deployId: process.env.DEPLOY_ID };
  const db = new PrismaClient();
  try {
    step = "database-authority";
    const identity = await db.$queryRaw<Array<{ role: string; database: string; exposed: boolean }>>`SELECT current_user AS role, current_database() AS database, has_schema_privilege('anon','icc','USAGE') OR has_schema_privilege('authenticated','icc','USAGE') OR has_schema_privilege('service_role','icc','USAGE') AS exposed`;
    assert.deepEqual(identity, [{ role: "terraqo_staging_runtime", database: "postgres", exposed: false }]);
    if (process.env.S20_OWNED_RECOVERY && process.env.S20_OWNED_RECOVERY !== "off") {
      assert.equal(stage, "prepare");
      step = "s20-owned-recovery";
      const { recoverS20OwnedStaging } = await import("./lib/s20-owned-recovery.mjs");
      await recoverS20OwnedStaging();
      return;
    }
    // Read-only preflight in both stages: never apply migrations from a deploy hook.
    step = "migration-ledger";
    // S18 fields are selected by shared document readers even with its UI flag off.
    // Reject an older database before building; hooks never apply this migration.
    for (const name of ["20261101000100_enterprise_publication_review", "20261102000100_selection_access_requests", "20261104000100_workspace_invitations", "20261104000200_customer_attention_followup", "20261104000300_workspace_evaluators", "20261120000300_professional_document_lifecycle"]) {
      const rows = await db.$queryRaw<Array<{ checksum: string }>>`SELECT checksum FROM icc._prisma_migrations WHERE migration_name=${name} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
      assert.equal(rows.length, 1);
      assert.ok(migrationSourceChecksums(await readFile(`prisma/migrations/${name}/migration.sql`)).has(rows[0].checksum));
    }
    await db.terraqoWorkspaceInvitation.findFirst({ select: { id: true } });
    await db.terraqoProfessionalDocument.findFirst({ select: { id: true, lifecycleVersion: true, withdrawnAt: true, replacesDocumentId: true } });
    await db.terraqoDocumentReplacementAttempt.findFirst({ select: { id: true } });
    const privileges = await db.$queryRaw<Array<{ permitted: boolean }>>`SELECT bool_and(has_table_privilege(current_user, 'icc."TerraqoWorkspaceInvitation"', privilege)) AS permitted FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS privilege`;
    assert.equal(privileges[0]?.permitted, true);
    if (stage === "prepare") {
      await writeFile("public/__terraqo_s22_candidate.json", JSON.stringify(marker));
      const env: NodeJS.ProcessEnv = { NODE_ENV: "production", ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|TMPDIR|TEMP|TMP|SYSTEMROOT|WINDIR|USERPROFILE|LOCALAPPDATA)$/i.test(key))) };
      execFileSync(process.execPath, ["node_modules/playwright/cli.js", "install", "chromium"], { env, timeout: 180000, windowsHide: true, stdio: "pipe" });
      if (s17Partition) {
        step = "s17-bounded-partition";
        const { verifyS17Partition } = await import("./verify-s17-partition");
        await verifyS17Partition();
        return;
      }
      const recoveryDiagnostic = process.env.S20_STAGING_DIAGNOSTIC_TARGET;
      if (process.env.S20_UPLOAD_RECOVERY && process.env.S20_UPLOAD_RECOVERY !== "off") {
        step = "s20-partial-upload-recovery";
        const { recoverS20PartialUploadStaging } = await import("./recover-s20-partial-upload-staging");
        await recoverS20PartialUploadStaging();
        return;
      }
      if (process.env.S20_UPLOAD_DIAGNOSTIC_TARGET && process.env.S20_UPLOAD_DIAGNOSTIC_TARGET !== "off") {
        step = "s20-partial-upload";
        const { verifyS20PartialUploadStaging } = await import("./verify-s20-partial-upload-staging");
        await verifyS20PartialUploadStaging();
        return;
      }
      if (process.env.S20_DRAFT_DIAGNOSTIC_TARGET && process.env.S20_DRAFT_DIAGNOSTIC_TARGET !== "off") {
        step = "s20-draft-conflict";
        const { verifyS20DraftsStaging } = await import("./verify-s20-drafts-staging");
        await verifyS20DraftsStaging();
        return;
      }
      if (recoveryDiagnostic && recoveryDiagnostic !== "off") {
        assert.match(recoveryDiagnostic, /^[a-f0-9]{40}\/[a-f0-9]{24}$/);
        assert.equal(process.env.S16_COLLABORATION_GATE, "synthetic-only");
        assert.equal(process.env.S18_STAGING_GATE, "off");
        for (const flag of ["S20_OWNED_RECOVERY", "S19_STAGING_DIAGNOSTIC_TARGET", "S24_STAGING_DIAGNOSTIC_TARGET"])
          assert.ok(!process.env[flag] || process.env[flag] === "off");
        const [servedCommit, servedDeploy] = recoveryDiagnostic.split("/");
        const previousCandidate = process.env.S22_STAGING_CANDIDATE_SHA;
        const previousDeploy = process.env.DEPLOY_ID;
        try {
          process.env.S22_STAGING_CANDIDATE_SHA = servedCommit;
          process.env.DEPLOY_ID = servedDeploy;
          step = "s20-served-recovery-diagnostic";
          const { verifyS16Collaboration } = await import("./verify-s16-collaboration");
          await verifyS16Collaboration();
        } finally {
          process.env.S22_STAGING_CANDIDATE_SHA = previousCandidate;
          process.env.DEPLOY_ID = previousDeploy;
        }
        return;
      }
      const archiveDiagnostic = process.env.S19_STAGING_DIAGNOSTIC_TARGET;
      if (archiveDiagnostic && archiveDiagnostic !== "off") {
        assert.match(archiveDiagnostic, /^[a-f0-9]{40}\/[a-f0-9]{24}$/);
        assert.equal(process.env.S10_STAGING_ARCHIVE_GATE, "archive");
        assert.equal(process.env.S18_STAGING_GATE, "off");
        assert.ok(!process.env.S24_STAGING_DIAGNOSTIC_TARGET || process.env.S24_STAGING_DIAGNOSTIC_TARGET === "off");
        const [servedCommit, servedDeploy] = archiveDiagnostic.split("/");
        // Pin both ends of this diagnostic to the existing deployment. This build
        // cancels after verification; it must never publish its generated marker.
        const previousCandidate = process.env.S22_STAGING_CANDIDATE_SHA;
        const previousDeploy = process.env.DEPLOY_ID;
        try {
          process.env.S22_STAGING_CANDIDATE_SHA = servedCommit;
          process.env.DEPLOY_ID = servedDeploy;
          step = "s19-served-archive-diagnostic";
          const { verifyS10Archive } = await import("./verify-s10-archive");
          await verifyS10Archive(origin);
        } finally {
          process.env.S22_STAGING_CANDIDATE_SHA = previousCandidate;
          process.env.DEPLOY_ID = previousDeploy;
        }
        console.log("PASS S19 diagnostic against served commit " + servedCommit);
        return;
      }
      const target = process.env.S24_STAGING_DIAGNOSTIC_TARGET;
      if (target && target !== "off") {
        assert.match(target, /^[a-f0-9]{40}\/[a-f0-9]{24}$/);
        const [servedCommit, servedDeploy] = target.split("/");
        const expected = { ...marker, commit: servedCommit, deployId: servedDeploy };
        async function confirmLiveTarget() {
          const reply = await fetch(origin + "/__terraqo_s22_candidate.json?probe=" + marker.deployId,
            { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000) });
          assert.equal(reply.status, 200);
          assert.deepEqual(await reply.json(), expected);
        }
        step = "live-publication-probe";
        await confirmLiveTarget();
        const recovery = process.env.S24_STAGING_RECOVER_INTERRUPTED;
        if (recovery && recovery !== "off") {
          assert.match(recovery, /^[a-f0-9-]{36}\/[a-f0-9]{12}$/);
          const [priorRunId, suffix] = recovery.split("/");
          assert.notEqual(priorRunId, process.env.PLATFORM_STAGING_S24_BLOB_RUN);
          const { recoverInterruptedS24 } = await import("./lib/s24-cleanup");
          await recoverInterruptedS24(db, priorRunId, suffix);
          console.log("PASS interrupted S24 fixture recovery");
        }
        await verifyHostedPublication(process.env);
        await confirmLiveTarget();
        console.log("PASS S24 diagnostic against served commit " + servedCommit);
        return;
      }
      console.log("PASS S22 staging preflight: target, commit and migration ledger verified; no fixtures written.");
      return;
    }
    const assertServed = async () => {
      const response = await fetch(`${origin}/__terraqo_s22_candidate.json?deploy=${marker.deployId}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000) });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), marker);
    };
    step = "served-candidate";
    await assertServed();
    if (process.env.S18_STAGING_GATE !== undefined && process.env.S18_STAGING_GATE !== "off") {
      step = "s18-retained-acceptance";
      const { verifyS18Staging } = await import("./verify-s18-staging");
      await verifyS18Staging(process.env.S18_STAGING_GATE === "preflight" ? "preflight" : "run");
      await assertServed();
      return;
    }
    if (process.env.S16_COLLABORATION_GATE === "synthetic-only") {
      step = "s16-collaboration";
      const { verifyS16Collaboration } = await import("./verify-s16-collaboration");
      await verifyS16Collaboration();
      await assertServed();
      console.log("PASS S16/S17 staging controls: journey verified; operator fixture-media cleanup and final review still required.");
      return;
    }
    if (process.env.S15_STAGING_CONVERSATION_GATE === "conversation") {
      step = "s15-conversation";
      const { verifyS15Conversation } = await import("./verify-s15-conversation");
      await verifyS15Conversation(origin);
      await assertServed();
      console.log("PASS S15 staging: contextual conversation journey verified.");
      return;
    }
    if (process.env.S14_STAGING_EVALUATION_GATE === "evaluation") {
      step = "s14-evaluation";
      const { verifyS14Evaluation } = await import("./verify-s14-evaluation");
      await verifyS14Evaluation(origin);
      await assertServed();
      console.log("PASS S14 staging: evaluation journey verified.");
      return;
    }
    if (process.env.S13_STAGING_DISCOVERY_GATE === "discovery") {
      step = "s13-discovery";
      const { verifyS13Discovery } = await import("./verify-s13-discovery");
      await verifyS13Discovery(origin);
      await assertServed();
      console.log(`PASS S13 staging: commit=${commit}; deploy=${marker.deployId}; discovery journey verified.`);
      return;
    }
    if (process.env.S12_STAGING_NEED_GATE === "need") {
      step = "s12-need";
      const { verifyS12Need } = await import("./verify-s12-need");
      await verifyS12Need(origin);
      await assertServed();
      console.log(`PASS S12 staging: commit=${commit}; deploy=${marker.deployId}; need journey verified.`);
      return;
    }
    if (process.env.S11_STAGING_RECORD_GATE === "record") {
      step = "s11-record";
      const { verifyS11Record } = await import("./verify-s11-record");
      await verifyS11Record(origin);
      await assertServed();
      console.log(`PASS S11 staging: commit=${commit}; deploy=${marker.deployId}; record journey verified.`);
      return;
    }
    if (process.env.S10_STAGING_ARCHIVE_GATE === "archive") {
      step = "s10-archive";
      const { verifyS10Archive } = await import("./verify-s10-archive");
      await verifyS10Archive(origin);
      await assertServed();
      console.log(`PASS S10 staging: commit=${commit}; deploy=${marker.deployId}; archive journey verified.`);
      return;
    }
    if (process.env.S09_STAGING_VISITOR_GATE === "visitor") {
      step = "s09-visitor";
      const { verifyS09Visitor } = await import("./verify-s09-visitor");
      await verifyS09Visitor(origin);
      await assertServed();
      console.log(`PASS S09 staging: commit=${commit}; deploy=${marker.deployId}; visitor journey verified.`);
      return;
    }
    if (process.env.S08_STAGING_REVIEW_GATE === "review") {
      step = "s08-review";
      const { verifyS08Review } = await import("./verify-s08-review");
      await verifyS08Review(origin);
      await assertServed();
      console.log(`PASS S08 staging: commit=${commit}; deploy=${marker.deployId}; reviewer journey verified.`);
      return;
    }
    if (process.env.S07_STAGING_ENDORSEMENT_GATE === "request") {
      step = "s07-endorsement";
      const { verifyS07Endorsement } = await import("./verify-s07-endorsement");
      await verifyS07Endorsement(origin);
      await assertServed();
      console.log(`PASS S07 staging: commit=${commit}; deploy=${marker.deployId}; endorsement request verified.`);
      return;
    }
    if (process.env.S06_STAGING_VISIBILITY_GATE === "visibility") {
      step = "s06-visibility";
      const { verifyS06Sharing } = await import("./verify-s06-sharing");
      await verifyS06Sharing(origin);
      await assertServed();
      console.log(`PASS S06 staging: commit=${commit}; deploy=${marker.deployId}; visibility and company approvals verified.`);
      return;
    }
    step = "authenticated-browser";
    await verifyWorkspaceAdministration(db, origin);
    step = "worklog-draft-devices";
    await verifyWorklogDraftConflict(origin);
    step = "worklog-clips";
    await verifyHostedWorklogClips(origin);
    if (process.env.S24_STAGING_VERIFICATION === "independent") {
      console.log("S24 requires a separate diagnostic receipt for this served commit.");
    } else if (process.env.PLATFORM_STAGING_S24_CONFIRM) {
      step = "public-acceptance";
      await assertServed();
      await verifyHostedPublication(process.env);
    }
    step = "final-candidate";
    await assertServed();
    console.log(`PASS S22 staging: commit=${commit}; deploy=${marker.deployId}; exact fixtures removed.`);
  } finally { await db.$disconnect(); }
}
admitS20Recovery(process.env, main).catch(error => {
  // Assertions may contain tokens/URLs. Log only structural diagnostics.
  const location = typeof error?.stack === "string" ? error.stack.match(/(?:recover-s20-partial-upload-staging|verify-s20-partial-upload-staging|test-s20-partial-upload-browser|s20-partial-upload-cleanup|workspace-administration-test-target|run-workspace-administration-staging|verify-worklog-draft-conflict|verify-s22-evaluator-browser|verify-hosted-worklog-clips|verify-s14-evaluation|s14-[a-z-]+|verify-s13-discovery|s13-[a-z-]+|verify-s12-need|s12-[a-z-]+|verify-s11-record|s11-[a-z-]+|verify-s10-archive|s10-[a-z-]+|verify-s09-visitor|s09-[a-z-]+|verify-s08-review|s08-[a-z-]+|verify-s07-endorsement|s07-[a-z-]+|verify-s06-sharing|s06-[a-z-]+)\.ts:\d+:\d+/)?.[0] : undefined;
  const code = error?.code ?? error?.errorCode;
  const errorType = /^[A-Za-z][A-Za-z0-9]{0,59}$/.test(error?.name || "") ? error.name : "UnknownError";
  const message = typeof error?.message === "string" ? error.message : "";
  const reason = /certificate|TLS|SSL/i.test(message) ? "DATABASE_TLS" : /authentication|password/i.test(message) ? "DATABASE_AUTH" :
    /[Qq]uery engine|[Ee]ngine.*not found|initialize.*client|prisma generate/i.test(message) ? "PRISMA_ENGINE" :
    /connect|reach database|timeout|closed.*connection/i.test(message) ? "DATABASE_CONNECTION" : "GATE_REJECTED";
  console.error(JSON.stringify({ s22Step: step, s22Failed: true, location, errorType, code: typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : reason }));
  process.exitCode = 1;
});
