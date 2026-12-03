import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { build } from "esbuild";
import { isolatedNativeFunctionResponse } from "../lib/capability/native-function-guard";

const expected = ["billing-reconcile.mts", "complaints-mail.mts", "cv-import-background.mts",
  "document-replacement-cleanup-background.mts", "document-replacement-cleanup.mts",
  "education-evidence-cleanup-background.mts", "education-evidence-cleanup.mts",
  "evidence-analysis-background.mts", "professional-document-cleanup.mts"];
type Probe = { imports: number; jobs: string[]; nodes: string[]; headers: Headers };
const probe: Probe = { imports: 0, jobs: [], nodes: [], headers: new Headers() };
const globals = globalThis as typeof globalThis & { __nativeCapabilityProbe?: Probe };

async function loadFunction(file: string) {
  const bundle = await build({ entryPoints: [`netlify/functions/${file}`], bundle: true,
    platform: "node", format: "esm", write: false, plugins: [{ name: "isolated-job-spies", setup(plugin) {
      plugin.onResolve({ filter: /\/(cv-import-extraction|evidence-analysis)$/ }, args => ({ path: args.path, namespace: "job-spy" }));
      plugin.onLoad({ filter: /.*/, namespace: "job-spy" }, args => ({ contents:
        `globalThis.__nativeCapabilityProbe.imports++;
         export async function ${args.path.endsWith("cv-import-extraction") ? "processCvImportJob" : "processEvidenceAnalysisJob"}(id) {
           globalThis.__nativeCapabilityProbe.jobs.push(id);
         }`, loader: "js" }));
    } }] });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}#${file}`) as Promise<{
    default: (request?: Request) => Promise<Response | void>;
    config: { background?: boolean; schedule?: string; method?: string };
  }>;
}

async function loadCommerceLayout() {
  const bundle = await build({ entryPoints: ["app/(commerce)/layout.tsx"], bundle: true, platform: "node",
    format: "esm", jsx: "automatic", write: false, plugins: [{ name: "layout-boundary-spies", setup(plugin) {
      plugin.onResolve({ filter: /^(next\/headers|react\/jsx-runtime|@\/components\/)/ }, args => ({ path: args.path, namespace: "ui-spy" }));
      plugin.onLoad({ filter: /.*/, namespace: "ui-spy" }, args => {
        if (args.path === "next/headers") return { contents: "export async function headers(){return globalThis.__nativeCapabilityProbe.headers;}" };
        if (args.path === "react/jsx-runtime") return { contents: `export const Fragment = "Fragment";
          export function jsx(type, props){globalThis.__nativeCapabilityProbe.nodes.push(type);return {type,props};} export const jsxs=jsx;` };
        const name = args.path.endsWith("commerce-shell") ? "CommerceShell"
          : args.path.endsWith("terraqo-public-header") ? "TerraqoPublicHeader" : "TerraqoPublicFooter";
        return { contents: `export const ${name}=${JSON.stringify(name)};` };
      });
    } }] });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}#commerce`) as Promise<{
    default: (props: { children: string }) => Promise<{ type: string; props: { children: string } }>;
  }>;
}

async function main() {
  assert.deepEqual((await readdir("netlify/functions")).filter(file => file.endsWith(".mts")).sort(), expected,
    "Every native function must be included in the isolation test");
  const names = ["TERRAQO_CAPABILITY_MODE", "CV_IMPORT_DISPATCH_SECRET", "EVIDENCE_ANALYSIS_DISPATCH_SECRET"] as const;
  const originalEnvironment = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  const originalProbe = globals.__nativeCapabilityProbe;
  globals.__nativeCapabilityProbe = probe;
  let fetches = 0;
  globalThis.fetch = async () => { fetches++; throw new Error("Unexpected network access"); };
  try {
    process.env.TERRAQO_CAPABILITY_MODE = "web";
    const functions = await Promise.all(expected.map(loadFunction));
    assert.equal(probe.imports, 0, "Loading native wrappers must not initialize privileged processors");
    const unreadable = new Proxy({} as Request, { get() { throw new Error("Isolated function read request data before denying"); } });
    for (const mode of ["web", "service"]) {
      process.env.TERRAQO_CAPABILITY_MODE = mode;
      for (const [index, handler] of functions.entries()) {
        const response = await handler.default(unreadable);
        assert.ok(response instanceof Response, expected[index]);
        assert.equal(response.status, 404, `${mode}: ${expected[index]}`);
        assert.equal(response.headers.get("cache-control"), "private, no-store");
        assert.ok(handler.config.background || handler.config.schedule, "Provider scheduling metadata is preserved");
      }
    }
    assert.equal(fetches, 0); assert.equal(probe.imports, 0); assert.deepEqual(probe.jobs, []);

    delete process.env.TERRAQO_CAPABILITY_MODE;
    assert.equal(isolatedNativeFunctionResponse(), null);
    const secret = "synthetic-dispatch-secret";
    process.env.CV_IMPORT_DISPATCH_SECRET = secret;
    process.env.EVIDENCE_ANALYSIS_DISPATCH_SECRET = secret;
    for (const [file, payload] of [["cv-import-background.mts", { importId: "synthetic-import" }],
      ["evidence-analysis-background.mts", { jobId: "synthetic-evidence" }]] as const) {
      const handler = functions[expected.indexOf(file)];
      await handler.default(new Request("https://example.invalid/job", { method: "POST", body: JSON.stringify(payload) }));
      const before: number = probe.jobs.length;
      await handler.default(new Request("https://example.invalid/job", { method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(payload) }));
      assert.equal(probe.jobs.length, before + 1, "Normal authenticated worker still dispatches exactly once");
    }
    assert.deepEqual(probe.jobs, ["synthetic-import", "synthetic-evidence"]);
    assert.equal(probe.imports, 2);
    assert.equal(fetches, 0);

    const commerce = await loadCommerceLayout();
    probe.headers.set("x-terraqo-pathname", "/portal/accesos");
    process.env.TERRAQO_CAPABILITY_MODE = "web";
    const bare = await commerce.default({ children: "portal-shell" });
    assert.equal(bare.type, "Fragment"); assert.equal(bare.props.children, "portal-shell");
    assert.deepEqual(probe.nodes, ["Fragment"], "Isolated access page must not construct public header/footer trees");
    delete process.env.TERRAQO_CAPABILITY_MODE;
    probe.nodes.length = 0;
    const normal = await commerce.default({ children: "portal-shell" });
    assert.equal(normal.type, "CommerceShell");
    assert.deepEqual(probe.nodes, ["TerraqoPublicHeader", "TerraqoPublicHeader", "TerraqoPublicFooter", "CommerceShell"]);
    console.log("PASS native capability boundary: 9 functions denied in both isolated modes before request access, processor import or I/O; normal workers and commerce rendering preserved.");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalProbe === undefined) delete globals.__nativeCapabilityProbe; else globals.__nativeCapabilityProbe = originalProbe;
    for (const name of names) {
      const value = originalEnvironment[name];
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}
main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
