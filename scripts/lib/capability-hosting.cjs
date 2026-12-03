const WEB_SITE_ID = "7b506f91-79df-4df2-a8ae-c9a745b4df36";
const SERVICE_SITE_ID = "3f04600d-561a-4843-a662-82cb417d1170";
const WEB_ORIGIN = "https://terraqo-s24-isolated-20261201.netlify.app";
const SERVICE_ORIGIN = "https://terraqo-s24-cap-svc-20261203.netlify.app";
const CAPABILITY_BRANCH = "codex/isolated-capability-4676a5d";
const WEB_KEYS = new Set([
  "TERRAQO_CAPABILITY_MODE", "TERRAQO_CAPABILITY_SERVICE_URL",
  "TERRAQO_CAPABILITY_TRANSPORT_KEY", "TERRAQO_CAPABILITY_WEB_ORIGIN",
  "TERRAQO_CAPABILITY_SERVICE_SITE_ID", "TERRAQO_CAPABILITY_SITE_PASSWORD",
]);
const forbiddenWebKey = /(?:DATABASE|DIRECT_URL|SHADOW_URL|PRISMA|SUPABASE|POSTGRES|MYSQL|MONGO|NEON|TURSO|REDIS|UPSTASH|^PG(?:HOST|PORT|USER|PASSWORD|DATABASE|SERVICE|PASSFILE|SSLMODE)$|AUTH_SECRET|NEXTAUTH_SECRET|SERVICE_ROLE|B5_GATE|PLATFORM_STAGING|STAGING_CONFIRM|STAGING_MUTATING|(?:OPENAI|GROQ|ANTHROPIC|CULQI|STRIPE|RESEND|AWS|AZURE|GOOGLE).*?(?:KEY|TOKEN|SECRET|CREDENTIAL))/i;
const credentialValue = /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|prisma(?:\+postgres)?):\/\/|[?&]api_key=|-----BEGIN .*PRIVATE KEY-----/i;
function check(ok, message) { if (!ok) throw new Error(message); }
function assertWebEnvironment(env, { remote = false } = {}) {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    check(!forbiddenWebKey.test(key), `Web environment contains forbidden key: ${key}`);
    check(!credentialValue.test(String(value)), `Web environment contains a database/provider credential in: ${key}`);
    if (remote) check(WEB_KEYS.has(key), `Web environment has an unapproved application key: ${key}`);
  }
  check(env.TERRAQO_CAPABILITY_MODE === "web", "Expected web capability mode");
  check(env.TERRAQO_CAPABILITY_SERVICE_URL === SERVICE_ORIGIN, "Service origin mismatch");
  check(env.TERRAQO_CAPABILITY_SERVICE_SITE_ID === SERVICE_SITE_ID, "Service site mismatch");
  check(env.TERRAQO_CAPABILITY_WEB_ORIGIN === WEB_ORIGIN, "Web origin mismatch");
  check(/^[a-f0-9]{64}$/.test(env.TERRAQO_CAPABILITY_TRANSPORT_KEY || ""), "Transport key must contain exactly 64 lowercase hexadecimal characters");
  check(typeof env.TERRAQO_CAPABILITY_SITE_PASSWORD === "string" && env.TERRAQO_CAPABILITY_SITE_PASSWORD.length >= 48, "Service perimeter password missing");
  if (env.SITE_ID !== undefined) check(env.SITE_ID === WEB_SITE_ID, "Web deployment site mismatch");
  if (env.BRANCH !== undefined) check(env.BRANCH === CAPABILITY_BRANCH, "Web deployment branch mismatch");
}
function assertServiceEnvironment(env) {
  check(env.TERRAQO_CAPABILITY_MODE === "service", "Expected service capability mode");
  check(env.SITE_ID === SERVICE_SITE_ID, "Service deployment site mismatch");
  check(env.TERRAQO_CAPABILITY_WEB_ORIGIN === WEB_ORIGIN, "Web origin mismatch");
  check(/^[a-f0-9]{64}$/.test(env.TERRAQO_CAPABILITY_TRANSPORT_KEY || ""), "Transport key must contain exactly 64 lowercase hexadecimal characters");
  check(typeof env.AUTH_SECRET === "string" && env.AUTH_SECRET.length >= 32, "Service auth secret missing");
  check(typeof env.DATABASE_URL === "string" && env.DATABASE_URL.startsWith("postgresql://"), "Service database credential missing");
  let database;
  try { database = new URL(env.DATABASE_URL); } catch { throw new Error("Invalid service database URL"); }
  check(database.pathname === "/postgres" && database.searchParams.get("schema") === "icc" && !database.hash && database.password.length > 0, "Isolated database or schema mismatch");
  check((database.hostname === "db.xbgyiwsojcnxyybpupmp.supabase.co" && decodeURIComponent(database.username) === "terraqo_staging_runtime") ||
    (database.hostname === "aws-1-sa-east-1.pooler.supabase.com" && decodeURIComponent(database.username) === "terraqo_staging_runtime.xbgyiwsojcnxyybpupmp"), "Isolated database host, project or role mismatch");
  check(["", "5432", "6543"].includes(database.port), "Isolated database port mismatch");
  check([...database.searchParams.keys()].every(key => ["schema", "sslmode", "connection_limit", "pool_timeout", "pgbouncer"].includes(key)), "Unexpected service database connection option");
  for (const key of Object.keys(env)) {
    check(!/^B5_GATE|^PLATFORM_STAGING|^S\d+_STAGING|^TERRAQO_STAGING_MUTATING_TESTS$/.test(key), `Runner-only key present in service: ${key}`);
    if (key !== "DATABASE_URL") check(!/(?:DATABASE_URL|DIRECT_URL|PRISMA|SUPABASE_SERVICE|^PGPASSWORD$)/i.test(key), `Additional database credential in service: ${key}`);
  }
  check(env.AUTH_URL === WEB_ORIGIN, "Auth origin must remain the public web origin");
  if (env.BRANCH !== undefined) check(env.BRANCH === CAPABILITY_BRANCH, "Service deployment branch mismatch");
}
module.exports = { WEB_SITE_ID, SERVICE_SITE_ID, WEB_ORIGIN, SERVICE_ORIGIN, CAPABILITY_BRANCH, WEB_KEYS, assertWebEnvironment, assertServiceEnvironment };
