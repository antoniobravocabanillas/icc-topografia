import assert from "node:assert/strict";
import { partitionFailureMetadata } from "./lib/s17-partition-failure";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";
import { chromium } from "@playwright/test";
import { sharingSession } from "./lib/s06-sharing-browser";
import { assertS17Partition, S17_JOURNEY_MS } from "./lib/s17-partition-contract";
import { assertS17Guards, cleanS17Partition, seedS17Partition } from "./lib/s17-partition-fixture";
import { verifyDisclosureJourney } from "./lib/s17-disclosure-browser";
import { verifyPartitionCancellation, type PartitionSessions } from "./lib/s17-partition-browser";
import { workspaceAdministrationStagingSite } from "./lib/workspace-administration-test-target";

/** Operator sequence for EACH partition (never performed by this runner):
 * reserve a NEW UUID, preserve the original pilot list, deliberately publish the
 * exact single partition workspace/flags, then pin that served SHA/deploy here.
 * A diagnostic build env cannot change the pilot compiled into the served app.
 * Run disclosure and cancellation separately with fresh UUIDs; restore the original
 * pilot list afterwards. This diagnostic only cancels its build; it never publishes.
 */
export async function verifyS17Partition() {
  const input = assertS17Partition(process.env), started = Date.now();
  if (input.partition === "core") {
    const { verifyS17Core } = await import("./verify-s17-core");
    return verifyS17Core();
  }
  const step = (phase: string) => console.log(JSON.stringify({ gate: "s17-partition", partition: input.partition, phase, run: input.run }));
  const candidate = async () => {
    if (input.target !== "staging") return;
    const response = await fetch(input.origin + "/__terraqo_s22_candidate.json?partition=" + input.run,
      { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { kind: "workspace-administration", siteId: workspaceAdministrationStagingSite,
      commit: input.servedCommit, deployId: input.servedDeployId });
  };
  step("identity"); await candidate();
  const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  try {
    assert.deepEqual(await db.$queryRaw`SELECT current_user AS role, current_database() AS database`,
      [{ role: input.target === "local" ? "terraqo_s22_test" : "terraqo_staging_runtime", database: "postgres" }]);
    await assertS17Guards(db);
    step("seed-fresh-accepted-provenance");
    const f = await seedS17Partition(db, input.run, input.partition);
    // Cleanup is armed ONLY after the entire SERIALIZABLE seed commits.
    const failures: unknown[] = [];
    let budgetExceeded = false;
    const failure = (phase: string, error: unknown) => {
      for (const item of error instanceof AggregateError ? error.errors.slice(0, 3) : [error])
        console.log(JSON.stringify({ gate: "s17-partition", phase, partition: input.partition, ...partitionFailureMetadata(item, phase === "journey-failed" && budgetExceeded) }));
    };
    const artifactDir = resolve("output/playwright/s17-partition", input.run);
    try {
      await mkdir(artifactDir, { recursive: true });
      const browser = await chromium.launch();
      
      const timer = setTimeout(() => { budgetExceeded = true; void browser.close().catch(() => {}); }, S17_JOURNEY_MS);
      try {
        step("real-authentication");
        const s: PartitionSessions = {
          company: await sharingSession(browser, input.origin, f.owner, f.password),
          professional: await sharingSession(browser, input.origin, f.author, f.password),
          other: await sharingSession(browser, input.origin, f.otherOwner, f.password),
          anonymous: await sharingSession(browser, input.origin),
        };
        // Prove the SERVED application's pilot is active; build env checks alone are insufficient.
        const entitlement = await s.company.request.get(input.origin + "/api/v1/entitlements", { timeout: 45_000, maxRedirects: 0 });
        assert.equal(entitlement.status(), 200);
        const actual = (await entitlement.json()).data;
        assert.equal(actual.workspaceId, f.workspace);
        assert.equal(actual.features.find((v: { feature: string }) => v.feature === "collaboration_closure")?.active, true,
          "Served app must explicitly enable the fresh partition workspace");
        const pages: [import("@playwright/test").Page, import("@playwright/test").Page] = [await s.company.newPage(), await s.professional.newPage()];
        const errors: string[] = [];
        pages.forEach(page => page.on("pageerror", error => errors.push(error.name)));
        step(input.partition + "-journey");
        if (input.partition === "disclosure") {
          for (const [i, area] of [[0, "admin"], [1, "portal"]] as const) {
            const r = await pages[i].goto(`${input.origin}/${area}/colaboraciones/${f.collaboration.id}/cierre`, { waitUntil: "domcontentloaded" });
            assert.equal(r?.status(), 200);
          }
          await verifyDisclosureJourney({ origin: input.origin, collaborationId: f.collaboration.id, db, f, sessions: s, pages, artifactDir });
        } else await verifyPartitionCancellation(db, f, s, pages, input.origin, artifactDir);
        assert.deepEqual(errors, []);
        assert.equal(await db.terraqoWorkspaceMember.count({ where: { userId: f.author } }), 0);
        assert.equal(budgetExceeded, false, "Partition journey exceeded its budget");
      } finally {
        clearTimeout(timer);
        // Await browser/request shutdown before deleting data; no detached Promise.race writer.
        await browser.close();
      }
    } catch (error) { failures.push(error); failure("journey-failed", error); }
    step("cleanup-independent-readback");
    try { await cleanS17Partition(db, f); step("cleanup-verified"); }
    catch (error) { failures.push(error); failure("cleanup-failed", error); }
    try { await candidate(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, "S17 partition failed; no receipt");
    const receipt = { gate: "s17-partition", passed: true, partition: input.partition, run: input.run,
      target: input.target, servedCommit: input.servedCommit, servedDeployId: input.servedDeployId,
      buildCommit: input.commit, buildDeployId: input.buildDeployId, workspace: input.workspace,
      fixture: "fresh-seeded-accepted-provenance", fullFlowEquivalent: false, cleanup: "independent-readback",
      elapsedMs: Date.now() - started, uploads: "none", artifactDir };
    console.log(JSON.stringify(receipt));
    return receipt;
  } finally { await db.$disconnect(); }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  verifyS17Partition().catch(() => { console.error("S17_PARTITION_FAILED: no acceptance receipt"); process.exitCode = 1; });
