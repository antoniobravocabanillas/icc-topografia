import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import { migrationSourceChecksums } from "./migration-source-checksums";

export const sharedStagingSite = "6b8c43fb-6083-450a-9b85-46a820fb6358";
export const sharedStagingOrigin = "https://terraqo-platform-staging.netlify.app";
const project = "mghdpciewbsowjrjwmwk";
export class SharedStagingMigrationPendingError extends Error {
  constructor() { super("Pending staging migration; apply through the separate migration procedure"); }
}

export function sharedStagingTarget(env: NodeJS.ProcessEnv, commit: string) {
  assert.equal(env.NETLIFY, "true");
  assert.equal(env.SITE_ID, sharedStagingSite);
  assert.equal(env.CONTEXT, "production");
  assert.equal(env.BRANCH, "codex/s22-evaluator-local");
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.equal(env.COMMIT_REF, commit);
  assert.match(env.DEPLOY_ID ?? "", /^[a-f0-9]{24}$/);
  assert.equal(env.PLATFORM_STAGING_SUPABASE_PROJECT_REF, project);
  assert.equal(env.PLATFORM_STAGING_DATABASE_ROLE, "terraqo_staging_runtime");
  for (const key of ["NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_PORTAL_URL", "NEXT_PUBLIC_ADMIN_URL", "NEXT_PUBLIC_API_URL", "AUTH_URL"]) {
    assert.ok([sharedStagingOrigin, `${sharedStagingOrigin}/`].includes(env[key] ?? ""));
  }
  let db: URL;
  try { db = new URL(env.DATABASE_URL ?? ""); } catch { throw new Error("Invalid staging database URL"); }
  assert.ok(["postgres:", "postgresql:"].includes(db.protocol));
  assert.ok(db.password && !db.hash && db.pathname === "/postgres");
  const user = decodeURIComponent(db.username);
  assert.ok((db.hostname === `db.${project}.supabase.co` && user === "terraqo_staging_runtime") ||
    (/^aws-[0-9]+-[a-z0-9]+(?:-[a-z0-9]+)*\.pooler\.supabase\.com$/.test(db.hostname) && user === `terraqo_staging_runtime.${project}`));
  assert.ok(!db.port || ["5432", "6543"].includes(db.port));
  const seen = new Set<string>();
  for (const [key, value] of db.searchParams) {
    assert.ok(!seen.has(key)); seen.add(key);
    assert.ok(["schema", "sslmode", "sslaccept", "connection_limit", "pool_timeout", "pgbouncer"].includes(key));
    if (key === "sslaccept") assert.equal(value, "strict");
    if (["connection_limit", "pool_timeout"].includes(key)) assert.match(value, /^[1-9]\d*$/);
    if (key === "pgbouncer") assert.ok(["true", "false"].includes(value));
  }
  assert.equal(db.searchParams.get("schema"), "icc");
  assert.ok(["require", "verify-ca", "verify-full"].includes(db.searchParams.get("sslmode") ?? ""));
  for (const key of ["DIRECT_URL", "B5_GATE_DATABASE_URL"]) if (env[key] !== undefined) assert.ok(env[key] === env.DATABASE_URL);
  return { kind: "shared-staging-readonly", siteId: sharedStagingSite, commit, deployId: env.DEPLOY_ID! };
}

/** Every database observation shares one server-enforced read-only transaction. */
export async function verifySharedStagingSchema(db: PrismaClient, sources: Map<string, Buffer>) {
  await db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const identity = await tx.$queryRaw`SELECT current_user AS role, current_database() AS database, current_setting('transaction_read_only') AS readonly, has_schema_privilege('anon','icc','USAGE') OR has_schema_privilege('authenticated','icc','USAGE') OR has_schema_privilege('service_role','icc','USAGE') AS exposed`;
    assert.deepEqual(identity, [{ role: "terraqo_staging_runtime", database: "postgres", readonly: "on", exposed: false }]);
    const ledger = await tx.$queryRaw<Array<{ migration_name: string; checksum: string; finished: boolean; rolled_back: boolean }>>`SELECT migration_name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back FROM icc._prisma_migrations`;
    for (const row of ledger) {
      if (row.rolled_back) continue;
      assert.ok(row.finished, "Unfinished migration");
      const source = sources.get(row.migration_name);
      assert.ok(source && migrationSourceChecksums(source).has(row.checksum), "Migration source mismatch");
    }
    for (const name of sources.keys()) {
      const applied = ledger.filter(row => row.migration_name === name && row.finished && !row.rolled_back).length;
      if (applied === 0) throw new SharedStagingMigrationPendingError();
      assert.equal(applied, 1, "Duplicate applied migration");
    }
    // Catalog-only shape checks avoid reading or asserting any fixture baseline.
    const shape = await tx.$queryRaw<Array<{ valid: boolean }>>`SELECT
      to_regclass('icc."TerraqoPublicationReview"') IS NOT NULL
      AND to_regclass('icc."TerraqoWorkspaceInvitation"') IS NOT NULL
      AND to_regclass('icc."TerraqoDocumentReplacementAttempt"') IS NOT NULL
      AND (SELECT count(*) = 3 FROM information_schema.columns WHERE table_schema='icc'
        AND table_name='TerraqoProfessionalDocument' AND column_name IN ('lifecycleVersion','withdrawnAt','replacesDocumentId'))
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='icc'
        AND table_name='TerraqoPublicProjection' AND column_name='snapshot')
      AND (SELECT bool_and(has_table_privilege(current_user, 'icc."TerraqoWorkspaceInvitation"', privilege))
        FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS privilege) AS valid`;
    assert.equal(shape[0]?.valid, true);
  }, { timeout: 60000, maxWait: 10000 });
}
