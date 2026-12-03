import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import policy from "./lib/capability-hosting.cjs";

const mode = process.env.TERRAQO_CAPABILITY_MODE;
if (mode === "web") policy.assertWebEnvironment(process.env);
else policy.assertServiceEnvironment(process.env);
assert.equal(readFileSync("netlify.toml","utf8").replaceAll("\r\n","\n"),readFileSync("deploy/capability/netlify.toml","utf8").replaceAll("\r\n","\n"));
assert.ok(readdirSync("deploy/capability/functions").every(name => name === ".gitkeep"));
function run(file, args, env) {
  const result = spawnSync(process.execPath,[file,...args],{env,stdio:"inherit"});
  if (result.error || result.status !== 0) throw new Error("Isolated build step failed");
}
// Prisma generates into the existing dependency tree. It does not need a database.
const commit = process.env.COMMIT_REF;
assert.match(commit ?? "", /^[a-f0-9]{40}$/);
assert.equal(process.env.SITE_ID, mode === "web" ? policy.WEB_SITE_ID : policy.SERVICE_SITE_ID);
writeFileSync("public/__terraqo_capability_candidate.json", JSON.stringify({mode,siteId:process.env.SITE_ID,commit}));
const buildEnv = {...process.env};
for (const key of Object.keys(buildEnv)) if (/DATABASE_URL|DIRECT_URL|AUTH_SECRET|TRANSPORT_KEY|SITE_PASSWORD/.test(key)) delete buildEnv[key];
assert.ok(existsSync("prisma/schema.prisma"));
run(resolve("node_modules/prisma/build/index.js"),["generate"],buildEnv);
run(resolve("node_modules/next/dist/bin/next"),["build"],buildEnv);
if (mode === "service") run("scripts/check-capability-manifest.mjs",[],buildEnv);
