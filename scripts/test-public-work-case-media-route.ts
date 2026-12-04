import assert from "node:assert/strict";
import { createRequire } from "node:module";

// Exercise the real HTTP handler with isolated storage/database doubles. No
// database, remote storage, credentials or live publication are accessed.
async function main() {
  const require = createRequire(__filename);
  const saved = new Map<string, NodeModule | undefined>();
  const replace = (specifier: string, exports: unknown) => {
    const id = require.resolve(specifier);
    saved.set(id, require.cache[id]);
    require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
  };
  const previousMode = process.env.TERRAQO_CAPABILITY_MODE;
  const previousError = console.error;
  const logs: unknown[][] = [];
  const calls: string[] = [];
  const bytes = new Uint8Array([82, 73, 70, 70, 0, 255, 87, 69, 66, 80]);
  const privateValue = "https://private-user:secret-password@private-host/private-storage-key?token=secret";
  let failureStage: string | undefined;
  let failure: unknown;
  let deniedStage: string | undefined;
  let missingMedia = false;
  let missingBlob = false;
  let authorizations = 0;
  const failAt = (stage: string) => {
    calls.push(stage);
    if (failureStage === stage) throw failure;
  };
  replace("../lib/prisma", { prisma: { terraqoWorklogMedia: { findFirst: async (query: unknown) => {
    failAt("media-lookup");
    assert.deepEqual(query, { where: { id: "media-id", contentType: "image/webp" }, select: { storageKey: true } });
    return missingMedia ? null : { storageKey: privateValue };
  } } } });
  replace("../lib/terraqo/public-work-case", { publicWorkCase: async (username: string, slug: string) => {
    assert.equal(username, "private-username");
    assert.equal(slug, "private-case");
    const stage = ++authorizations === 1 ? "pre-authorization" : "post-authorization";
    failAt(stage);
    return deniedStage === stage ? null : { items: [{ media: [{ id: "media-id" }] }] };
  } });
  replace("../lib/server/media", { getWorklogEvidenceStore: () => ({ getWithMetadata: async (key: string, options: unknown) => {
    failAt("blob-read");
    assert.equal(key, privateValue);
    assert.deepEqual(options, { type: "arrayBuffer" });
    if (missingBlob) return null;
    return { data: failureStage === "response" ? { [Symbol.toPrimitive]: () => { throw failure; } } : bytes.buffer };
  } }) });
  console.error = (...args: unknown[]) => { logs.push(args); };
  try {
    const { GET } = await import("../app/api/public/cv/[username]/trabajos/[slug]/media/[mediaId]/route");
    const send = () => GET(new Request("https://example.test/private-username/private-case/media-id", {
      headers: { "x-terraqo-media-trace": "attacker-supplied", authorization: privateValue },
    }), { params: Promise.resolve({ username: "private-username", slug: "private-case", mediaId: "media-id" }) });
    const reset = () => {
      failureStage = undefined;
      failure = undefined;
      deniedStage = undefined;
      missingMedia = missingBlob = false;
      authorizations = 0;
      logs.length = calls.length = 0;
    };
    const noDiagnostic = (response: Response) => {
      assert.equal(response.headers.get("x-terraqo-media-stage"), null);
      assert.equal(response.headers.get("x-terraqo-media-trace"), null);
      assert.equal(logs.length, 0);
    };
    const failureResponse = async (response: Response) => {
      assert.equal(response.status, 500);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.equal(await response.text(), "");
    };
    process.env.TERRAQO_CAPABILITY_MODE = "service";
    const success = await send();
    assert.equal(success.status, 200);
    assert.deepEqual(new Uint8Array(await success.arrayBuffer()), bytes);
    assert.equal(success.headers.get("content-type"), "image/webp");
    assert.equal(success.headers.get("content-disposition"), "inline");
    assert.equal(success.headers.get("cache-control"), "private, no-store, no-transform");
    assert.equal(success.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(calls, ["pre-authorization", "media-lookup", "blob-read", "post-authorization"]);
    noDiagnostic(success);

    for (const missing of ["pre-authorization", "media", "blob", "post-authorization"]) {
      reset();
      deniedStage = missing;
      missingMedia = missing === "media";
      missingBlob = missing === "blob";
      const response = await send();
      assert.equal(response.status, 404);
      assert.equal(await response.text(), "");
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      noDiagnostic(response);
      assert.equal(calls.length, { "pre-authorization": 1, media: 2, blob: 3, "post-authorization": 4 }[missing]);
    }

    const traces = new Set<string>();
    for (const stage of ["pre-authorization", "media-lookup", "blob-read", "post-authorization", "response"]) {
      reset();
      failureStage = stage;
      failure = { code: "P2028", message: privateValue, stack: privateValue, meta: { query: privateValue } };
      const response = await send();
      await failureResponse(response);
      const trace = response.headers.get("x-terraqo-media-trace")!;
      assert.match(trace, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.equal(response.headers.get("x-terraqo-media-stage"), stage);
      assert.deepEqual(logs, [[{ stage, trace, code: "P2028" }]]);
      assert.ok(!JSON.stringify(logs).includes(privateValue));
      traces.add(trace);
    }
    assert.equal(traces.size, 5);

    for (const [error, code] of [
      [{ message: privateValue, code: privateValue, meta: { code: privateValue } }, "UNKNOWN"],
      [{ cause: { code: "ECONNRESET", message: privateValue } }, "ECONNRESET"],
      [{ meta: { code: "42501", message: privateValue } }, "42501"],
      [{ code: "P9999" }, "UNKNOWN"],
      [null, "UNKNOWN"],
      [{ get code() { throw new Error(privateValue); } }, "UNKNOWN"],
    ] as const) {
      reset();
      failureStage = "blob-read";
      failure = error;
      const response = await send();
      await failureResponse(response);
      assert.deepEqual(logs, [[{ stage: "blob-read", trace: response.headers.get("x-terraqo-media-trace"), code }]]);
    }

    for (const mode of [undefined, "web", "invalid"]) {
      reset();
      if (mode === undefined) delete process.env.TERRAQO_CAPABILITY_MODE;
      else process.env.TERRAQO_CAPABILITY_MODE = mode;
      failureStage = "pre-authorization";
      failure = new Error(privateValue);
      await assert.rejects(send, (error: unknown) => error === failure);
      assert.equal(logs.length, 0);
    }
    console.log("PASS public work case media: unchanged bytes/headers, authorization before and after blob read, 404 short-circuits, five sanitized failure stages, unique UUID v4 traces, allowlisted codes and service-only diagnostics (isolated doubles).");
  } finally {
    console.error = previousError;
    if (previousMode === undefined) delete process.env.TERRAQO_CAPABILITY_MODE;
    else process.env.TERRAQO_CAPABILITY_MODE = previousMode;
    for (const [id, value] of saved) {
      if (value) require.cache[id] = value;
      else delete require.cache[id];
    }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
