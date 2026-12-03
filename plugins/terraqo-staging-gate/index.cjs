/* eslint-disable @typescript-eslint/no-require-imports -- Netlify loads this local plugin through its CommonJS entrypoint. */
const { spawnSync } = require("node:child_process");
const { runWithSafeProgress } = require("./safe-progress.cjs");
const { resolve } = require("node:path");
const { assertProductionEnvironment } = require("./production-environment.cjs");
const { assertWebEnvironment, assertServiceEnvironment, SERVICE_SITE_ID } = require("../../scripts/lib/capability-hosting.cjs");
const stagingSite = "7b506f91-79df-4df2-a8ae-c9a745b4df36";
const sharedStagingSite = "6b8c43fb-6083-450a-9b85-46a820fb6358";

async function run(stage, { utils }) {
  // Capability installations never inherit the monolith's mutating build runner.
  // The service's fixed site identity also prevents silently omitting the mode.
  if (process.env.TERRAQO_CAPABILITY_MODE || process.env.SITE_ID === SERVICE_SITE_ID) {
    try {
      if (process.env.TERRAQO_CAPABILITY_MODE === "web") assertWebEnvironment(process.env);
      else assertServiceEnvironment(process.env);
    } catch (error) { utils.build.failBuild(error.message); return; }
    console.log(`PASS capability ${process.env.TERRAQO_CAPABILITY_MODE} ${stage} environment boundary; S24 remains an independent operator run.`);
    return;
  }
  if (stage === "prepare") {
    try { assertProductionEnvironment(process.env); }
    catch (error) { utils.build.failBuild(error.message); return; }
  }
  if (process.env.SITE_ID === sharedStagingSite) {
    // Shared staging is never a fixture runner. Legacy phase/diagnostic values
    // cannot select a mutating path here, including in the post-deploy hook.
    const result = await runWithSafeProgress(process.execPath,
      ["--import", "tsx", resolve("scripts/verify-shared-staging-readonly.ts"), stage],
      { cwd: process.cwd(), env: process.env, encoding: "utf8", timeout: 120000, shell: false });
    const location = /^SHARED_CHECK (?:verify-)?shared-staging-readonly:\d+:\d+ (?:CHECK|P\d{4})$/m.exec(result.stderr || "");
    if (location) console.log(location[0]);
    if (result.status === 0) console.log(`PASS shared staging read-only ${stage} commit=${process.env.COMMIT_REF} deploy=${process.env.DEPLOY_ID}`);
    if (result.status !== 0) utils.build.failBuild((result.stderr || "").includes("Shared staging read-only FAIL: MIGRATION_PENDING.")
      ? "Shared staging MIGRATION_PENDING: apply pending migrations through the separate procedure; this read-only hook applies no migration."
      : "Shared staging read-only identity/schema verification failed; no acceptance fixtures were executed.");
    else if (stage === "verify" && utils.status?.show) utils.status.show({
      title: "Shared staging read-only checks passed",
      summary: "Identity, migration ledger and private schema verified. Authenticated acceptance remains a separate isolated gate.",
    });
    return;
  }
  if (process.env.SITE_ID !== stagingSite) {
    if (process.env.PLATFORM_STAGING_CLOUD_CONFIRM) utils.build.failBuild("Staging gate configured on a different site.");
    return;
  }
  const attention = process.env.PLATFORM_STAGING_CLOUD_PHASE === "customer-attention";
  const s22 = process.env.PLATFORM_STAGING_CLOUD_PHASE === "workspace-administration";
  const runner = s22 ? "scripts/run-workspace-administration-staging.ts" : attention ? "scripts/run-customer-attention-staging.ts" : "scripts/run-platform-staging-cloud.ts";
  if (s22 && stage === "prepare") {
    // Netlify can restore an older generated client from its dependency cache.
    // Generate before importing the preflight, using no database/provider credentials.
    const env = { NODE_ENV: "production", DATABASE_URL: "postgresql://unused:unused@127.0.0.1:1/postgres?schema=icc", DIRECT_URL: "postgresql://unused:unused@127.0.0.1:1/postgres?schema=icc" };
    for (const [key, value] of Object.entries(process.env)) if (/^(PATH|HOME|TMPDIR|TEMP|TMP|SYSTEMROOT|WINDIR|USERPROFILE|LOCALAPPDATA)$/i.test(key)) env[key] = value;
    const generation = spawnSync(process.execPath, [resolve("node_modules/prisma/build/index.js"), "generate"], {
      cwd: process.cwd(), env, encoding: "utf8", timeout: 120000, shell: false,
    });
    if (generation.status !== 0) { utils.build.failBuild("Pinned Prisma client generation failed before staging preflight."); return; }
    console.log("PASS generated Prisma client from current staging source before preflight.");
  }
  // The pinned diagnostic covers multiple real browser sessions, expiry and final
  // cleanup. Hosted evidence reached the replay checks near the old 18m limit.
  // Only this non-publishing prebuild gets a fixed 35m budget; failures still fail.
  const extendedDiagnostic = s22 && stage === "prepare" &&
    /^[a-f0-9]{40}\/[a-f0-9]{24}$/.test(process.env.S20_STAGING_DIAGNOSTIC_TARGET || "");
  const s17Partition = s22 && [process.env.S17_ACCEPTANCE_PARTITION, process.env.S17_STAGING_DIAGNOSTIC_TARGET]
    .some(value => value !== undefined && value !== "off");
  const partitionBudget = process.env.S17_ACCEPTANCE_PARTITION === "core" ? 1_200_000 : 960_000;
  const result = await runWithSafeProgress(process.execPath, ["--import", "tsx", resolve(runner), stage], {
    cwd: process.cwd(), env: process.env, encoding: "utf8", timeout: s17Partition ? partitionBudget : extendedDiagnostic ? 2_100_000 : 1_100_000, shell: false,
  });
  // Raw output is retained only in bounded buffers for the structural summary.
  // The helper emits allowlisted progress while the runner is still active.
  const diagnostics = `${result.stdout || ""}\n${result.stderr || ""}`;
  const partitionReceipts = [];
  const draftReceipts = [];
  const uploadReceipts = [];
  const uploadRecoveryReceipts = [];
  const attentionSteps = [];
  for (const line of diagnostics.split(/\r?\n/)) {
    try {
      const entry = JSON.parse(line);
      if (entry.gate === "s17-partition" && entry.passed === true) partitionReceipts.push(entry);
      if (entry.gate === "s20-drafts" && entry.passed === true) draftReceipts.push(entry);
      if (entry.gate === "s20-partial-upload" && entry.passed === true) uploadReceipts.push(entry);
      if (entry.gate === "s20-upload-recovery" && entry.passed === true) uploadRecoveryReceipts.push(entry);
      const phase = entry.phase || entry.failedPhase;
      if (["s06", "s07", "s08", "s09", "s10", "s11", "s12", "s13", "s14", "s15", "s16-s17-draft", "s18-preflight", "s18-hosted"].includes(entry.gate) && /^[a-z0-9-]{1,60}$/.test(phase || "")) {
        attentionSteps.push(entry.gate + ":" + phase);
        if (/^[a-z0-9-]{1,60}$/.test(entry.journeyPhase || "")) attentionSteps.push("journey:" + entry.journeyPhase);
        for (const key of ["actual", "expected"]) if (Number.isSafeInteger(entry[key])) attentionSteps.push(key + ":" + entry[key]);
      }
      if (entry.gate === "s16-s17-draft" && ["verified", "failed"].includes(entry.cleanup)) {
        attentionSteps.push("cleanup:" + entry.cleanup);
        if (/^[a-f0-9-]{36}$/.test(entry.run || "")) attentionSteps.push("run:" + entry.run);
      }
      for (const key of ["s22Step", "attentionStep", "authenticatedAttentionFailedAt", "attentionCleanup", "errorType", "code"]) {
        if (typeof entry[key] === "string" && /^[A-Za-z0-9_-]{1,60}$/.test(entry[key])) attentionSteps.push(`${key}:${entry[key]}`);
      }
    } catch { /* Never emit raw error text, credentials or customer content. */ }
  }
  const locations = [...new Set(diagnostics.match(/(?:s24-acceptance|s24-readers|s24-cleanup|hosted-public-work-case|test-platform-staging-[a-z0-9-]+|run-platform-staging-cloud|platform-staging-cloud|recover-s20-partial-upload-staging|verify-s20-partial-upload-staging|test-s20-partial-upload-browser|s20-partial-upload-cleanup|workspace-administration-test-target|run-workspace-administration-staging|test-workspace-administration-authenticated|verify-s16-collaboration|s16-[a-z-]+|verify-s15-conversation|s15-[a-z-]+|verify-s14-evaluation|s14-[a-z-]+|verify-s13-discovery|s13-[a-z-]+|verify-s12-need|s12-[a-z-]+|verify-s11-record|s11-[a-z-]+|verify-s10-archive|s10-[a-z-]+|verify-s09-visitor|s09-[a-z-]+|verify-s08-review|s08-[a-z-]+|verify-s07-endorsement|s07-[a-z-]+|verify-s06-sharing|s06-[a-z-]+)\.ts:\d+:\d+/g) || [])].slice(0, 6);
  const codes = [...new Set(diagnostics.match(/\b(?:ERR_ASSERTION|TimeoutError|P\d{4}|SOURCE_REVOKED|PROVIDER_UNAVAILABLE)\b/g) || [])].slice(0, 6);
  const receipt = partitionReceipts[0];
  const partitionReceiptValid = !s17Partition || (stage === "prepare" && partitionReceipts.length === 1 &&
    ["disclosure", "cancellation", "core"].includes(receipt.partition) &&
    (receipt.partition !== "core" || (receipt.media?.cleanup === "operator-owned" &&
      `${receipt.media.store}/${receipt.media.key}/${receipt.media.sha256}` === process.env.S17_CORE_MEDIA_CONFIRM)) &&
    receipt.partition === process.env.S17_ACCEPTANCE_PARTITION && receipt.run === process.env.S17_PARTITION_RUN &&
    receipt.target === "staging" && receipt.buildCommit === process.env.COMMIT_REF && receipt.buildDeployId === process.env.DEPLOY_ID &&
    `${receipt.servedCommit}/${receipt.servedDeployId}` === process.env.S17_STAGING_DIAGNOSTIC_TARGET &&
    receipt.workspace === process.env.S17_EXCLUSIVE_FIXTURE_WORKSPACE && receipt.fullFlowEquivalent === false &&
    receipt.fixture === (receipt.partition === "core" ? "fresh-prerequisites-real-proposal-closure" : "fresh-seeded-accepted-provenance") && receipt.cleanup === "independent-readback" &&
    Number.isSafeInteger(receipt.elapsedMs) && receipt.elapsedMs >= 0 && receipt.elapsedMs < partitionBudget);
  const draftMode = !!process.env.S20_DRAFT_DIAGNOSTIC_TARGET && process.env.S20_DRAFT_DIAGNOSTIC_TARGET !== "off";
  const draftReceipt = draftReceipts[0];
  const draftValid = !draftMode || (stage === "prepare" && draftReceipts.length === 1 &&
    draftReceipt.run === process.env.S20_DRAFT_RUN &&
    `${draftReceipt.commit}/${draftReceipt.deployId}` === process.env.S20_DRAFT_DIAGNOSTIC_TARGET &&
    draftReceipt.cleanup === "independent-readback-operator-owned-tombstone");
  const uploadMode = !!process.env.S20_UPLOAD_DIAGNOSTIC_TARGET && process.env.S20_UPLOAD_DIAGNOSTIC_TARGET !== "off";
  const uploadReceipt = uploadReceipts[0];
  const uploadValid = !uploadMode || (stage === "prepare" && uploadReceipts.length === 1 &&
    uploadReceipt.run === process.env.S20_UPLOAD_RUN &&
    `${uploadReceipt.commit}/${uploadReceipt.deployId}` === process.env.S20_UPLOAD_DIAGNOSTIC_TARGET &&
    uploadReceipt.fault === "browser-before-second-dispatch" &&
    uploadReceipt.cleanup === "independent-readback-operator-owned-blobs");
  const uploadRecoveryMode = !!process.env.S20_UPLOAD_RECOVERY && process.env.S20_UPLOAD_RECOVERY !== "off";
  const recovery = uploadRecoveryReceipts[0];
  const uploadRecoveryValid = !uploadRecoveryMode || (stage === "prepare" && !uploadMode && !draftMode &&
    uploadRecoveryReceipts.length === 1 && recovery.run === process.env.S20_UPLOAD_RECOVERY &&
    recovery.acceptancePassed === false && recovery.cleanup === "independent-readback-operator-owned-blobs");
  if (result.status !== 0 || !partitionReceiptValid || !draftValid || !uploadValid || !uploadRecoveryValid || (uploadMode && draftMode)) {
    const fail = stage === "verify" ? utils.build.failPlugin : utils.build.failBuild;
    fail(`Staging ${stage} failed; production release remains blocked. ${JSON.stringify({ locations, codes, attentionSteps: attentionSteps.slice(-12) })}`);
  } else if (uploadRecoveryMode) {
    console.log(JSON.stringify({gate:"s20-upload-recovery",run:recovery.run,passed:true,acceptancePassed:false,cleanup:recovery.cleanup}));
    utils.build.cancelBuild("S20 known failed upload run cleaned; acceptance remains pending; existing deployment remains active.");
  } else if (uploadMode) {
    console.log(JSON.stringify({ gate: "s20-partial-upload", passed: true, run: uploadReceipt.run,
      commit: uploadReceipt.commit, deployId: uploadReceipt.deployId, fault: uploadReceipt.fault, cleanup: uploadReceipt.cleanup }));
    utils.build.cancelBuild("S20 partial upload and DB cleanup passed; operator-owned blob cleanup required; existing deployment remains active.");
  } else if (draftMode) {
    console.log(JSON.stringify({ gate: "s20-drafts", passed: true, run: draftReceipt.run,
      commit: draftReceipt.commit, deployId: draftReceipt.deployId, cleanup: draftReceipt.cleanup }));
    utils.build.cancelBuild("S20 draft journey and DB cleanup passed; operator-owned tombstone cleanup required; existing deployment remains active.");
  } else if (s17Partition && stage === "prepare") {
    utils.build.cancelBuild("S17 bounded partition completed and cleaned; bounded coverage only, not full-flow equivalence; existing deploy remains active.");
  } else if (s22 && stage === "prepare" && process.env.S20_OWNED_RECOVERY && process.env.S20_OWNED_RECOVERY !== "off") {
    utils.build.cancelBuild("S20 owned recovery completed; the existing deploy remains active.");
  } else if (s22 && stage === "prepare" && process.env.S20_STAGING_DIAGNOSTIC_TARGET && process.env.S20_STAGING_DIAGNOSTIC_TARGET !== "off") {
    utils.build.cancelBuild("S20 staging diagnostic completed; the existing deploy remains active.");
  } else if (s22 && stage === "prepare" && process.env.S19_STAGING_DIAGNOSTIC_TARGET && process.env.S19_STAGING_DIAGNOSTIC_TARGET !== "off") {
    utils.build.cancelBuild("S19 staging diagnostic completed; the existing deploy remains active.");
  } else if (s22 && stage === "prepare" && process.env.S24_STAGING_DIAGNOSTIC_TARGET && process.env.S24_STAGING_DIAGNOSTIC_TARGET !== "off") {
    utils.build.cancelBuild("S24 staging diagnostic completed; the existing deploy remains active.");
  } else if (stage === "verify" && utils.status?.show) {
    if (process.env.S18_STAGING_GATE === "preflight") {
      utils.status.show({ title: "S18 staging preflight passed", summary: `Read-only readiness only; authenticated S18 acceptance remains pending. commit=${process.env.COMMIT_REF}; deploy=${process.env.DEPLOY_ID}` });
      return;
    }
    if (process.env.S18_STAGING_GATE === "synthetic-retained") {
      utils.status.show({ title: "S18 staging journey passed", summary: `S18 authenticated acceptance; private synthetic fixtures retained for audit. commit=${process.env.COMMIT_REF}; deploy=${process.env.DEPLOY_ID}` });
      return;
    }
    utils.status.show({ title: "Staging gate verified", summary: `PASS ${process.env.S16_COLLABORATION_GATE === "synthetic-only" ? "S16/S17 controls (fixture-media cleanup and final review required)" : process.env.S15_STAGING_CONVERSATION_GATE === "conversation" ? "S15 journey (operator media cleanup required)" : process.env.S14_STAGING_EVALUATION_GATE === "evaluation" ? "S14 evaluation" : process.env.S13_STAGING_DISCOVERY_GATE === "discovery" ? "S13 discovery" : process.env.S12_STAGING_NEED_GATE === "need" ? "S12 need" : process.env.S11_STAGING_RECORD_GATE === "record" ? "S11 record" : process.env.S10_STAGING_ARCHIVE_GATE === "archive" ? "S10 archive" : process.env.S09_STAGING_VISITOR_GATE === "visitor" ? "S09 visitor" : process.env.S08_STAGING_REVIEW_GATE === "review" ? "S08 review" : process.env.S07_STAGING_ENDORSEMENT_GATE === "request" ? "S07 endorsement" : process.env.S06_STAGING_VISIBILITY_GATE === "visibility" ? "S06 visibility" : process.env.PLATFORM_STAGING_CLOUD_PHASE}; commit=${process.env.COMMIT_REF}; deploy=${process.env.DEPLOY_ID}` });
  }
}

module.exports = {
  onPreBuild: (context) => run("prepare", context),
  // Post-deploy verification of the isolated site. This does not approve or
  // prevent a production deploy; the separate release gate consumes its result.
  onSuccess: (context) => run("verify", context),
};
