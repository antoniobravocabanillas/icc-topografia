import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { PrismaClient } from "@prisma/client";
import { partitionFlags, partitionWorkspace } from "./lib/s17-partition-contract";
import { assertWorkspaceAdministrationTestTarget } from "./lib/workspace-administration-test-target";
import { verifyS17Core } from "./verify-s17-core";
import { coreMedia } from "./lib/s17-core-fixture";
import { getWorklogEvidenceStore } from "../lib/server/media";
import { createHash } from "node:crypto";

async function main() {
  assert.equal(process.env.S17_PARTITION_TEST_SYNTHETIC, "confirmed");
  assert.equal(assertWorkspaceAdministrationTestTarget(process.env, "http://127.0.0.1:3000"), "local");
  const db = new PrismaClient();
  try {
    assert.deepEqual(await db.$queryRaw`SELECT current_database() AS db,current_user AS role,current_setting('data_directory') AS data`,
      [{ db: "postgres", role: "terraqo_s22_test", data: process.env.S17_PARTITION_TEST_DATA_DIRECTORY }]);
    const tsconfig = await readFile("tsconfig.json");
    try {
      for (const partition of ["core"] as const) {
        const probe = createServer();
        probe.listen(0, "127.0.0.1"); await once(probe, "listening");
        const address = probe.address(); assert.ok(address && typeof address !== "string");
        await new Promise<void>(resolve => probe.close(() => resolve()));
        const origin = `http://127.0.0.1:${address.port}`, run = randomUUID();
        Object.assign(process.env, { NODE_ENV: "development", AUTH_SECRET: randomBytes(32).toString("hex"), AUTH_TRUST_HOST: "true",
          S16_ORIGIN: origin, S17_ACCEPTANCE_PARTITION: partition, S17_PARTITION_RUN: run,
          S17_PARTITION_CONFIRM: `${partition}/${run}`, S17_EXCLUSIVE_FIXTURE_WORKSPACE: partitionWorkspace(run),
          TERRAQO_B5_PILOT_WORKSPACE_IDS: partitionWorkspace(run), S22_STAGING_CANDIDATE_SHA: "a".repeat(40),
          ...Object.fromEntries(partitionFlags.map(flag => [flag, "true"])),
          ...Object.fromEntries(["AUTH_URL", "NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_PORTAL_URL", "NEXT_PUBLIC_ADMIN_URL", "NEXT_PUBLIC_API_URL"].map(key => [key, origin])) });
        const media = await coreMedia(run), store = getWorklogEvidenceStore();
        assert.equal(process.env.NETLIFY, undefined);
        assert.equal(await store.getWithMetadata(media.key, { type: "arrayBuffer" }), null);
        assert.equal(await store.getMetadata?.(media.key), null);
        process.env.S17_CORE_MEDIA_CONFIRM = `${media.store}/${media.key}/${media.sha256}`;
        let mediaCreated = false;
        const child = fork("scripts/lib/s17-partition-local-server.ts", [], {
          execArgv: ["--import", "tsx"], env: process.env, stdio: ["ignore", "pipe", "pipe", "ipc"],
        });
        // Keep server output private; only structural diagnostics leave this test.
        let tail = "";
        child.stdout?.on("data", data => { tail = (tail + data.toString()).slice(-32_000); });
        child.stderr?.on("data", data => { tail = (tail + data.toString()).slice(-32_000); });
        const exited = once(child, "exit");
        try {
          const ready = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Local Next startup timeout")), 120_000);
            child.once("message", message => { clearTimeout(timer); if (message === "ready") resolve(); else reject(new Error("Unexpected server reply")); });
            child.once("exit", () => { clearTimeout(timer); reject(new Error("Local Next exited before readiness")); });
            child.once("error", reject);
          });
          await ready;
          // Next must finish preparing before local-media provisioning.
          assert.equal(await store.getWithMetadata(media.key, { type: "arrayBuffer" }), null);
          await store.set(media.key, Uint8Array.from(media.bytes).buffer, { onlyIfNew: true });
          mediaCreated = true;
          const receipt = await verifyS17Core();
          assert.equal(receipt.passed, true); assert.equal(receipt.fullFlowEquivalent, false);
          await writeFile("output/s17-core-local-receipt.json", JSON.stringify(receipt, null, 2) + "\n");
          console.log("PASS S17 local real-auth HTTP/browser " + partition + " with final cleanup receipt");
        } catch (error) {
          console.error("S17_LOCAL_BROWSER_FAILURE", { partition,
            locations: tail.match(/(?:app|lib|scripts)[/\\][A-Za-z0-9/\\_.-]+:\d+:\d+/g)?.slice(-5),
            codes: tail.match(/\b(?:P\d{4}|ERR_[A-Z_]+)\b/g)?.slice(-5) });
          throw error;
        } finally {
          if (child.connected) child.send("close");
          const timer = setTimeout(() => child.kill(), 15_000);
          await exited; clearTimeout(timer);
          if (mediaCreated) {
          const existing = await store.getWithMetadata(media.key, { type: "arrayBuffer" });
          assert.ok(existing);
          assert.equal(createHash("sha256").update(Buffer.from(existing.data)).digest("hex"), media.sha256);
          await store.delete(media.key);
          assert.equal(await store.getWithMetadata(media.key, { type: "arrayBuffer" }), null);
          assert.equal(await store.getMetadata?.(media.key), null);
          console.log("PASS core exact local media manifest unchanged then removed");
          }
        }
      }
    } finally {
      // Next dev may add its private generated-types path. Restore only its known edit.
      const current = await readFile("tsconfig.json");
      if (!current.equals(tsconfig)) {
        const originalJson = JSON.parse(tsconfig.toString()), currentJson = JSON.parse(current.toString());
        currentJson.include = currentJson.include.filter((entry: string) => entry !== "output/s17-partition-next/types/**/*.ts");
        assert.deepEqual(currentJson, originalJson, "Concurrent tsconfig edit; refusing restoration");
        await writeFile("tsconfig.json", tsconfig);
      }
    }
  } finally { await db.$disconnect(); }
}
main().catch(error => {
  const diagnostics = (e: { name?: string; code?: string; stack?: string; errors?: unknown[] }): object => ({ name: e?.name, code: e?.code,
    locations: e?.stack?.split("\n").filter(line => /scripts/.test(line)).slice(0, 5),
    causes: e?.errors?.map(value => diagnostics(value as typeof e)) });
  console.error(JSON.stringify({ gate: "s17-partition-local", failure: diagnostics(error) }));
  process.exitCode = 1;
});
