import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";
import { chromium } from "@playwright/test";
import { sharingSession } from "./lib/s06-sharing-browser";
import { journey } from "./lib/s16-collaboration-browser";
import { ownedIds } from "./lib/s16-collaboration-fixture";
import { assertS17Partition, S17_CORE_JOURNEY_MS as S17_JOURNEY_MS, S17_CORE_HOSTED_MS as S17_HOSTED_MS } from "./lib/s17-partition-contract";
import { assertS17Guards } from "./lib/s17-partition-fixture";
import { coreMedia, seedS17Core } from "./lib/s17-core-fixture";
import { coreGraph, cleanS17Core } from "./lib/s17-core-cleanup";
import { partitionFailureMetadata } from "./lib/s17-partition-failure";
import { workspaceAdministrationStagingSite } from "./lib/workspace-administration-test-target";

export async function verifyS17Core() {
  const input = assertS17Partition(process.env), started = Date.now();
  assert.equal(input.partition, "core");
  const media = await coreMedia(input.run);
  // Hosted manifest is explicit, exclusive to this fresh run, and provisioned by
  // the operator. This runner performs no provider storage operations.
  assert.equal(process.env.S17_CORE_MEDIA_CONFIRM, `${media.store}/${media.key}/${media.sha256}`);
  const step = (phase: string) => console.log(JSON.stringify({ gate: "s17-partition", partition: "core", phase, run: input.run }));
  const candidate = async () => {
    if (input.target !== "staging") return;
    const r = await fetch(input.origin + "/__terraqo_s22_candidate.json?core=" + input.run,
      { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000) });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { kind: "workspace-administration", siteId: workspaceAdministrationStagingSite,
      commit: input.servedCommit, deployId: input.servedDeployId });
  };
  step("identity"); await candidate();
  const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  try {
    assert.deepEqual(await db.$queryRaw`SELECT current_user AS role,current_database() AS database`,
      [{ role: input.target === "local" ? "terraqo_s22_test" : "terraqo_staging_runtime", database: "postgres" }]);
    await assertS17Guards(db);
    step("seed-prerequisites-no-accepted-provenance");
    const f = await seedS17Core(db, input.run), ids = { ...ownedIds(), requests: [] as string[], proposalKeys: [] as string[] };
    const failures: unknown[] = [];
    let exceeded = false;
    const failed = (phase: string, error: unknown) => {
      for (const e of error instanceof AggregateError ? error.errors.slice(0, 4) : [error])
        console.log(JSON.stringify({ gate: "s17-partition", partition: "core", phase, ...partitionFailureMetadata(e, exceeded) }));
    };
    try {
      const browser = await chromium.launch();
      const timer = setTimeout(() => { exceeded = true; void browser.close().catch(() => {}); }, S17_JOURNEY_MS);
      try {
        const sessions = {
          company: await sharingSession(browser, input.origin, f.owner, f.password),
          professional: await sharingSession(browser, input.origin, f.author, f.password),
          other: await sharingSession(browser, input.origin, f.otherOwner, f.password),
          anonymous: await sharingSession(browser, input.origin),
        };
        const entitlement = await sessions.company.request.get("/api/v1/entitlements", { timeout: 45_000, maxRedirects: 0 });
        assert.equal(entitlement.status(), 200);
        const actual = (await entitlement.json()).data;
        assert.equal(actual.workspaceId, f.workspace);
        assert.equal(actual.features.find((v: { feature: string }) => v.feature === "collaboration_closure")?.active, true);
        await journey(sessions, db, f, ids, input.origin, step, true);
        assert.equal(exceeded, false);
        assert.equal(ids.certificates.length, 1); assert.equal(ids.revisions.length, 2);
        assert.equal(await db.terraqoCertificateDisclosure.count({ where: { certificateId: { in: ids.certificates } } }), 0);
      } finally { clearTimeout(timer); await browser.close(); }
    } catch (error) { failures.push(error); failed("journey-failed", error); }
    // Discover only bounded, receipt-rooted descendants; a failure here deliberately
    // refuses deletion rather than adopting an unknown/lost-response graph.
    step("cleanup-independent-readback");
    try {
      const graph = await db.$transaction(tx => coreGraph(tx, f, ids), { isolationLevel: "RepeatableRead", timeout: 45_000 });
      await cleanS17Core(db, f, graph);
      step("cleanup-verified");
    } catch (error) { failures.push(error); failed("cleanup-failed", error); }
    try { await candidate(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, "Core failed; no acceptance receipt");
    assert.ok(Date.now() - started < S17_HOSTED_MS);
    const receipt = { gate: "s17-partition", passed: true, partition: "core", run: input.run, target: input.target,
      servedCommit: input.servedCommit, servedDeployId: input.servedDeployId, buildCommit: input.commit, buildDeployId: input.buildDeployId,
      workspace: input.workspace, fixture: "fresh-prerequisites-real-proposal-closure", fullFlowEquivalent: false,
      cleanup: "independent-readback", elapsedMs: Date.now() - started, uploads: "none",
      media: { store: media.store, key: media.key, sha256: media.sha256, cleanup: "operator-owned" },
      coverage: "context-request-proposal-lost-ack-acceptance-closure-correction-v2-private-certificate-isolation" };
    console.log(JSON.stringify(receipt)); return receipt;
  } finally { await db.$disconnect(); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  verifyS17Core().catch(() => { console.error("S17_CORE_FAILED: no acceptance receipt"); process.exitCode = 1; });
