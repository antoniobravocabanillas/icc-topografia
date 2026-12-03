import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, dirname } from "node:path";

const root = "app/api";
function wrappers(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return wrappers(path);
    return entry.name === "route.capability.ts" ? [path] : [];
  });
}
const expected = wrappers(root).map(path => {
  assert.match(readFileSync(path, "utf8"), /privateOperation<Context>/);
  return "/api/" + relative(root, dirname(path)).replaceAll("\\", "/") + "/route";
}).sort();
const manifest = JSON.parse(readFileSync(".next/server/app-paths-manifest.json", "utf8"));
assert.equal(expected.length, 22);
assert.deepEqual(Object.keys(manifest).sort(), expected);
console.log("PASS private build exposes exactly 22 capability route entries");
