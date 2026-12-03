import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { SharedStagingMigrationPendingError, sharedStagingOrigin, sharedStagingSite, sharedStagingTarget, verifySharedStagingSchema } from "./lib/shared-staging-readonly";

const commit = "a".repeat(40);
const env: NodeJS.ProcessEnv = {
  NODE_ENV: "production",
  NETLIFY: "true", SITE_ID: sharedStagingSite, CONTEXT: "production", BRANCH: "codex/s22-evaluator-local",
  COMMIT_REF: commit, DEPLOY_ID: "b".repeat(24),
  PLATFORM_STAGING_SUPABASE_PROJECT_REF: "mghdpciewbsowjrjwmwk", PLATFORM_STAGING_DATABASE_ROLE: "terraqo_staging_runtime",
  DATABASE_URL: "postgresql://terraqo_staging_runtime.mghdpciewbsowjrjwmwk:synthetic@aws-0-sa-east-1.pooler.supabase.com:5432/postgres?schema=icc&sslmode=require",
};
for (const key of ["AUTH_URL", "NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_PORTAL_URL", "NEXT_PUBLIC_ADMIN_URL", "NEXT_PUBLIC_API_URL"]) env[key] = sharedStagingOrigin;
assert.equal(sharedStagingTarget(env, commit).kind, "shared-staging-readonly");
// Stale fixture diagnostics and their pinned SHA cannot select acceptance here.
assert.deepEqual(sharedStagingTarget({ ...env, PLATFORM_STAGING_CLOUD_PHASE: "workspace-administration", S22_STAGING_CANDIDATE_SHA: "c".repeat(40), S24_STAGING_DIAGNOSTIC_TARGET: "stale" }, commit), sharedStagingTarget(env, commit));
for (const change of [
  { SITE_ID: "7b506f91-79df-4df2-a8ae-c9a745b4df36" }, { COMMIT_REF: "c".repeat(40) },
  { BRANCH: "main" }, { CONTEXT: "deploy-preview" }, { NEXT_PUBLIC_SITE_URL: "https://terraqoglobal.com" },
  { DATABASE_URL: env.DATABASE_URL!.replace("mghdpciewbsowjrjwmwk", "xbgyiwsojcnxyybpupmp") },
  { DATABASE_URL: env.DATABASE_URL! + "&options=unsafe" }, { DATABASE_URL: env.DATABASE_URL! + "&schema=icc" },
  { DATABASE_URL: env.DATABASE_URL!.replace("sslmode=require", "sslmode=disable") }, { DIRECT_URL: "foreign" },
]) assert.throws(() => sharedStagingTarget({ ...env, ...change }, commit));

async function main() {
  const source = Buffer.from("SELECT 1;\n");
  const sources = new Map([["migration", source]]);
  const valid = { migration_name: "migration", checksum: createHash("sha256").update(source).digest("hex"), finished: true, rolled_back: false };
  for (const scenario of ["valid", "crlf", "checksum", "missing", "duplicate", "unfinished", "exposed", "shape", "readonly"] as const) {
    const statements: string[] = [];
    const db = { $transaction: async (run: (tx: unknown) => Promise<void>) => run({
      $executeRaw: async (parts: TemplateStringsArray) => { statements.push(parts.join("?")); return 0; },
      $queryRaw: async (parts: TemplateStringsArray) => {
        const query = parts.join("?"); statements.push(query);
        if (query.includes("current_user AS role")) return [{ role: "terraqo_staging_runtime", database: "postgres", readonly: scenario === "readonly" ? "off" : "on", exposed: scenario === "exposed" }];
        if (query.includes("_prisma_migrations")) return scenario === "missing" ? [] : scenario === "duplicate" ? [valid, valid] : [{ ...valid, ...(scenario === "checksum" ? { checksum: "bad" } : {}), ...(scenario === "crlf" ? { checksum: createHash("sha256").update(source.toString().replace(/\n/g, "\r\n")).digest("hex") } : {}), ...(scenario === "unfinished" ? { finished: false } : {}) }];
        return [{ valid: scenario !== "shape" }];
      },
    }) } as unknown as PrismaClient;
    if (scenario === "valid" || scenario === "crlf") await verifySharedStagingSchema(db, sources);
    else if (scenario === "missing") await assert.rejects(verifySharedStagingSchema(db, sources), SharedStagingMigrationPendingError);
    else await assert.rejects(verifySharedStagingSchema(db, sources));
    assert.equal(statements[0], "SET TRANSACTION READ ONLY");
    assert.ok(statements.slice(1).every(sql => /^SELECT\s/.test(sql)));
  }
  console.log("Shared staging readonly PASS: exact identity, stale diagnostics ignored, transaction read-only, ledger and private schema rejection paths.");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
