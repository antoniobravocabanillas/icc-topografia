import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const siteId = "6b8c43fb-6083-450a-9b85-46a820fb6358";
const branch = "codex/s22-evaluator-local";
const repo = "antoniobravocabanillas/icc-topografia";
const storeName = "terraqo-worklog-evidence";
const root = fileURLToPath(new URL("../", import.meta.url));
const directory = path.join(root, "output", "s17-core-staging-blobs");
const states = ["preparing", "prepared", "cleaning", "cleaned"];
class OperatorError extends Error {}
function check(condition, message) {
  if (!condition) throw new OperatorError(message);
}
function uuid(value) {
  check(typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value), "Expected a lowercase UUIDv4");
  return value;
}
function candidateSha(value) {
  check(typeof value === "string" && /^[a-f0-9]{40}$/.test(value), "Expected a full lowercase commit SHA");
  return value;
}
// Mirrors coreMedia(run) without loading its Prisma/bcrypt seeding dependencies.
async function fixture(run) {
  uuid(run);
  const bytes = await readFile(new URL("./fixtures/public-archive/media/nivelacion.webp", import.meta.url));
  return { key: `worklog-evidence/s17-core/${run}/reference.webp`, size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"), bytes };
}
function descriptor({ key, size, sha256 }) { return { key, size, sha256 }; }
function equalRecord(actual, expected) {
  return actual && typeof actual === "object" && !Array.isArray(actual) &&
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => actual[key] === value);
}
async function validateManifest(manifest) {
  check(manifest?.siteId === siteId && manifest.branch === branch && manifest.store === storeName &&
    states.includes(manifest.state), "Manifest identity or lifecycle mismatch");
  candidateSha(manifest.candidate);
  uuid(manifest.runId);
  uuid(manifest.ownerId);
  check(Array.isArray(manifest.assets) && manifest.assets.length === 1 &&
    equalRecord(manifest.assets[0], descriptor(await fixture(manifest.runId))), "Manifest asset prefix or content mismatch");
  return manifest;
}
async function readManifest(dir) {
  let raw;
  try { raw = await readFile(path.join(dir, "active.json"), "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  return validateManifest(JSON.parse(raw));
}
async function saveManifest(dir, manifest, state) {
  const next = await validateManifest({ ...manifest, state });
  const temp = path.join(dir, `active-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600, flush: true });
    await rename(temp, path.join(dir, "active.json"));
  } finally { await rm(temp, { force: true }); }
  return next;
}
function metadata(manifest, asset) {
  return { s17CoreOwner: manifest.ownerId, s17CoreRun: manifest.runId, candidate: manifest.candidate,
    siteId, branch, store: storeName, sha256: asset.sha256, size: String(asset.size) };
}
async function readAsset(store, manifest, asset) {
  const row = await store.getWithMetadata(asset.key, { type: "arrayBuffer", consistency: "strong" });
  if (row === null) return "absent";
  if (!equalRecord(row?.metadata, metadata(manifest, asset))) return "foreign";
  return Buffer.from(row.data).equals(asset.bytes) ? "verified" : "changed";
}
async function dbCleanupProof(dir, manifest) {
  let proof;
  try { proof = JSON.parse(await readFile(path.join(dir, "..", "s17-core-db-cleanup-verified.json"), "utf8")); }
  catch { throw new OperatorError("Parent DB cleanup readback artifact required"); }
  check(equalRecord(proof, { run: manifest.runId, candidate: manifest.candidate, passed: true, remainingRows: 0 }),
    "Parent DB cleanup readback artifact mismatch");
}

// Injectable provider surface for offline tests. The CLI alone constructs an authenticated staging store.
export async function blobOperation(command, { dir, store, candidate, expectedRun }) {
  check(["prepare", "inspect", "cleanup"].includes(command), "Expected prepare, inspect or cleanup");
  uuid(expectedRun);
  if (command === "prepare") candidateSha(candidate);
  await mkdir(dir, { recursive: true });
  const canonical = await realpath(dir);
  const scope = createHash("sha256").update(process.platform === "win32" ? canonical.toLowerCase() : canonical).digest("hex").slice(0, 32);
  const name = `terraqo-s17-core-operator-${scope}`;
  const endpoint = process.platform === "win32" ? "\\\\.\\pipe\\" + name
    : process.platform === "linux" ? "\0" + name : path.join(tmpdir(), name + ".sock");
  const lock = createServer(socket => socket.destroy());
  try {
    await new Promise((resolve, reject) => { lock.once("error", reject); lock.listen(endpoint, resolve); });
  } catch { throw new OperatorError("Could not acquire the local S17 core operator lock"); }
  try {
    const active = await readManifest(dir);
    if (command === "prepare") {
      check(!active || active.state === "cleaned", "An active run already exists; inspect or clean it first");
      if (active) {
        check(active.runId !== expectedRun, "A cleaned run cannot be reused");
        check(await readAsset(store, active, await fixture(active.runId)) === "absent", "Previous run key unexpectedly present");
      }
      const asset = await fixture(expectedRun);
      const manifest = await saveManifest(dir, { siteId, branch, store: storeName, candidate,
        runId: expectedRun, ownerId: randomUUID(), assets: [descriptor(asset)] }, "preparing");
      // Never adopt a pre-existing key, even when its bytes match the fixture.
      check(await readAsset(store, manifest, asset) === "absent", "Fixture key already exists; ownership not adopted");
      let result;
      try {
        result = await store.set(asset.key, Uint8Array.from(asset.bytes).buffer,
          { onlyIfNew: true, metadata: metadata(manifest, asset) });
      } catch { /* An ambiguous write is resolved only by exact strong owner and byte readback. */ }
      check(!result || result.modified === true, "Fixture key collision; ownership not adopted");
      check(await readAsset(store, manifest, asset) === "verified", "Prepare readback failed; preparing manifest retained");
      return await saveManifest(dir, manifest, "prepared");
    }
    check(active && active.runId === expectedRun, "No matching active owner manifest");
    const asset = await fixture(active.runId);
    if (command === "inspect") return { ...active, readback: [{ key: asset.key, status: await readAsset(store, active, asset) }] };
    // No implicit DB evidence, including retries or an already absent object.
    await dbCleanupProof(dir, active);
    if (active.state === "cleaned") {
      check(await readAsset(store, active, asset) === "absent", "Cleaned key unexpectedly present");
      return active;
    }
    const cleaning = await saveManifest(dir, active, "cleaning");
    const status = await readAsset(store, cleaning, asset);
    check(status === "absent" || status === "verified", "Ownership or byte mismatch; cleaning manifest retained");
    if (status === "verified") {
      // The OS lock serializes this local operator. As in S24, remote writers must
      // respect run isolation: the provider has no atomic metadata-conditional delete.
      try { await store.delete(asset.key); } catch { /* Strong absence resolves a lost delete acknowledgment. */ }
    }
    check(await readAsset(store, cleaning, asset) === "absent", "Cleanup incomplete; cleaning manifest retained");
    return await saveManifest(dir, cleaning, "cleaned");
  } catch (error) {
    // Never expose provider errors, signed URLs, auth values or arbitrary file contents.
    if (error instanceof OperatorError) throw error;
    throw new OperatorError("Operator command failed; inspect active.json before retrying");
  } finally { await new Promise(resolve => lock.close(resolve)); }
}

export function confirmCandidate(requested, git) {
  candidateSha(requested);
  check(git(["branch", "--show-current"]) === branch, "Wrong local checkout branch");
  check(git(["status", "--porcelain", "--untracked-files=all"]) === "", "Prepare requires a clean checkout");
  const candidate = candidateSha(git(["rev-parse", "HEAD"]));
  check(requested === candidate, "Requested candidate differs from local HEAD");
  const url = git(["remote", "get-url", "origin"]);
  check([`https://github.com/${repo}`, `https://github.com/${repo}.git`, `git@github.com:${repo}.git`,
    `ssh://git@github.com/${repo}.git`].includes(url), "Unexpected origin repository");
  const ref = `refs/heads/${branch}`;
  check(git(["ls-remote", "--exit-code", "--refs", "origin", ref]) === `${candidate}\t${ref}`, "Remote branch differs from local HEAD");
  return candidate;
}
export function confirmSite(site) {
  check(site?.id === siteId && site.name === "terraqo-platform-staging" &&
    site.ssl_url === "https://terraqo-platform-staging.netlify.app" &&
    site.build_settings?.repo_path === repo && site.build_settings?.repo_branch === branch,
  "Staging site, repository or configured branch mismatch");
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  check(["prepare", "inspect", "cleanup"].includes(command) && args.length === (command === "prepare" ? 2 : 1),
    "Usage: node scripts/s17-core-staging-blobs.mjs prepare <candidateSHA> <runUUID> | inspect <runUUID> | cleanup <runUUID>");
  check(!process.env.NETLIFY && !process.env.CI, "Local operator only");
  const expectedRun = uuid(args[command === "prepare" ? 1 : 0]);
  const git = args => execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
    windowsHide: true, timeout: 30000 }).trim();
  git(["check-ignore", "-q", "--", "output/s17-core-staging-blobs/active.json"]);
  const candidate = command === "prepare" ? confirmCandidate(args[0], git) : undefined;
  const cliFile = new URL("../node_modules/netlify-cli/package.json", import.meta.url);
  check(JSON.parse(await readFile(cliFile, "utf8")).version === "26.0.1", "Pinned local Netlify CLI required");
  const sdk = createRequire(cliFile);
  const { getAPIToken } = await import(pathToFileURL(sdk.resolve("@netlify/dev-utils")).href);
  const { NetlifyAPI } = await import(pathToFileURL(sdk.resolve("@netlify/api")).href);
  const { getStore } = await import("@netlify/blobs");
  const token = await getAPIToken();
  check(typeof token === "string" && token.length > 0, "Local Netlify CLI login required");
  confirmSite(await new NetlifyAPI(token).getSite({ site_id: siteId }));
  const store = getStore({ siteID: siteId, name: storeName, token, consistency: "strong" });
  const receipt = await blobOperation(command, { dir: directory, store, candidate, expectedRun });
  console.log(JSON.stringify({ siteId, branch, candidate: receipt.candidate, runId: receipt.runId,
    state: receipt.state, assets: receipt.assets, readback: receipt.readback, manifest: "output/s17-core-staging-blobs/active.json" }));
  if (command === "inspect" && ["prepared", "cleaned"].includes(receipt.state))
    check(receipt.readback[0].status === (receipt.state === "prepared" ? "verified" : "absent"), "Remote readback differs from manifest state");
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  main().catch(error => {
    console.error(error instanceof OperatorError ? error.message : "Operator command failed; inspect active.json before retrying");
    process.exitCode = 1;
  });
