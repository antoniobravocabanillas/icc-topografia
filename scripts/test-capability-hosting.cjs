/* eslint-disable @typescript-eslint/no-require-imports -- Direct Node tests exercise the CommonJS build-plugin policy. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { assertWebEnvironment, assertServiceEnvironment, WEB_SITE_ID, SERVICE_SITE_ID, WEB_ORIGIN, SERVICE_ORIGIN } = require("./lib/capability-hosting.cjs");
const web = { TERRAQO_CAPABILITY_MODE: "web", TERRAQO_CAPABILITY_SERVICE_URL: SERVICE_ORIGIN,
  TERRAQO_CAPABILITY_SERVICE_SITE_ID: SERVICE_SITE_ID, TERRAQO_CAPABILITY_WEB_ORIGIN: WEB_ORIGIN,
  TERRAQO_CAPABILITY_TRANSPORT_KEY: "a".repeat(64), TERRAQO_CAPABILITY_SITE_PASSWORD: "p".repeat(64) };
test("web accepts only the fixed isolated topology and approved remote keys", () => {
  assert.doesNotThrow(() => assertWebEnvironment(web, { remote: true }));
  for (const [key, value] of Object.entries({ SITE_ID: SERVICE_SITE_ID, TERRAQO_CAPABILITY_SERVICE_URL: "https://terraqoglobal.com", AUTH_SECRET: "x", PGHOST: "localhost", DATABASE_URL: "", B5_GATE_DATABASE_URL: "x", SUPABASE_SERVICE_ROLE_KEY: "x", DIRECT_URL: "x", OPENAI_API_KEY: "x", OPAQUE_ALIAS: "postgresql://user:secret@host/db", OTHER_ALIAS: "prisma+postgres://host/?api_key=secret" })) {
    assert.throws(() => assertWebEnvironment({ ...web, [key]: value }));
  }
  assert.throws(() => assertWebEnvironment({ ...web, UNKNOWN_TOKEN: "secret" }, { remote: true }));
  for (const patch of [{ BRANCH: "main" }, { TERRAQO_CAPABILITY_TRANSPORT_KEY: "a".repeat(65) }, { TERRAQO_CAPABILITY_SITE_PASSWORD: undefined }]) assert.throws(() => assertWebEnvironment({ ...web, ...patch }));
});
test("service requires its own site and excludes runner credential and mutation aliases", () => {
  const service = { TERRAQO_CAPABILITY_MODE: "service", SITE_ID: SERVICE_SITE_ID, TERRAQO_CAPABILITY_WEB_ORIGIN: WEB_ORIGIN,
    TERRAQO_CAPABILITY_TRANSPORT_KEY: "a".repeat(64), AUTH_SECRET: "s".repeat(48), AUTH_URL: WEB_ORIGIN, DATABASE_URL: "postgresql://terraqo_staging_runtime.xbgyiwsojcnxyybpupmp:fixture@aws-1-sa-east-1.pooler.supabase.com:6543/postgres?schema=icc&sslmode=require" };
  assert.doesNotThrow(() => assertServiceEnvironment(service));
  for (const [key, value] of Object.entries({ SITE_ID: WEB_SITE_ID, AUTH_URL: SERVICE_ORIGIN, B5_GATE_DATABASE_URL: "x", PLATFORM_STAGING_CLOUD_PHASE: "workspace-administration", S24_STAGING_DIAGNOSTIC_TARGET: "on", TERRAQO_STAGING_MUTATING_TESTS: "on" })) {
    assert.throws(() => assertServiceEnvironment({ ...service, [key]: value }));
  }
  for (const DATABASE_URL of [service.DATABASE_URL.replace('xbgyiwsojcnxyybpupmp', 'mghdpciewbsowjrjwmwk'), service.DATABASE_URL.replace('terraqo_staging_runtime', 'postgres'), service.DATABASE_URL.replace('schema=icc', 'schema=public'), service.DATABASE_URL + '&options=unsafe']) assert.throws(() => assertServiceEnvironment({ ...service, DATABASE_URL }));
  assert.throws(() => assertServiceEnvironment({ ...service, BRANCH: 'main' }));
});
