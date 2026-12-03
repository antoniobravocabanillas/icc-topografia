import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { SharedStagingMigrationPendingError, sharedStagingOrigin, sharedStagingTarget, verifySharedStagingSchema } from "./lib/shared-staging-readonly";

async function main() {
  const stage = process.argv[2];
  assert.ok(process.argv.length === 3 && ["prepare", "verify"].includes(stage));
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) assert.ok(!existsSync(name));
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).trim();
  const marker = sharedStagingTarget(process.env, commit);
  const sources = new Map<string, Buffer>();
  for (const entry of await readdir("prisma/migrations", { withFileTypes: true })) {
    if (entry.isDirectory()) sources.set(entry.name, await readFile(`prisma/migrations/${entry.name}/migration.sql`));
  }
  // Load Prisma only after rejecting dotenv and foreign targets. No app modules,
  // browser, recovery helper or mutating acceptance phase is imported.
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  try { await verifySharedStagingSchema(db, sources); } finally { await db.$disconnect(); }
  if (stage === "prepare") await writeFile("public/__terraqo_shared_staging_candidate.json", JSON.stringify(marker));
  else {
    const reply = await fetch(`${sharedStagingOrigin}/__terraqo_shared_staging_candidate.json?deploy=${marker.deployId}`, {
      method: "GET", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000),
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), marker);
  }
  console.log(`Shared staging read-only ${stage}: PASS; acceptance remains pending.`);
}
void main().catch(error => {
  // Log only source coordinates and typed codes; assertion messages can contain credentials.
  const frame = String(error?.stack ?? "").match(/(shared-staging-readonly|verify-shared-staging-readonly)\.ts:(\d+):(\d+)/);
  const code = /^P\d{4}$/.test(error?.code ?? "") ? error.code : "CHECK";
  if (frame) console.error(`SHARED_CHECK ${frame[1]}:${frame[2]}:${frame[3]} ${code}`);
  console.error(error instanceof SharedStagingMigrationPendingError
    ? "Shared staging read-only FAIL: MIGRATION_PENDING. Apply pending migrations separately; this hook performs no migration."
    : "Shared staging read-only verification failed (identity/schema/candidate); no fixture phase executed.");
  process.exitCode = 1;
});
