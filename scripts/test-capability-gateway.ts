import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { forwardCapability } from "../lib/capability/gateway";
import { operationFor, requestSignature, serviceOrigin, webOrigin } from "../lib/capability/transport";

async function main() {
  const listPath = "/api/public/cv/perfil/trabajos/paginas/";
  for (const selector of ["resumen", "inicio", "desde-caso_1", "desde-" + "a".repeat(160)]) {
    assert.equal(operationFor("GET", listPath + selector), "case.list");
    assert.equal(operationFor("POST", listPath + selector), null);
  }
  for (const selector of ["1", "desde-", "desde-" + "a".repeat(161), "desde-a/b", "otro"]) {
    assert.equal(operationFor("GET", listPath + selector), null);
  }
  const site = "3f04600d-561a-4843-a662-82cb417d1170";
  const key = randomBytes(32).toString("hex");
  const savedFetch = globalThis.fetch;
  const password = randomBytes(48).toString("hex");
  const mode = process.env.TERRAQO_CAPABILITY_MODE;
  assert.equal(process.env.DATABASE_URL,undefined);
  Object.assign(process.env,{TERRAQO_CAPABILITY_MODE:"web", TERRAQO_CAPABILITY_SERVICE_URL:serviceOrigin,
    TERRAQO_CAPABILITY_TRANSPORT_KEY:key, TERRAQO_CAPABILITY_SITE_PASSWORD:password});
  let calls = 0;
  try {
    globalThis.fetch = async (input,init) => {
      calls++;
      const url = new URL(String(input));
      assert.equal(url.origin,serviceOrigin);
      if (url.pathname === "/") {
        assert.equal(init?.method,"POST");
        assert.equal((init?.body as URLSearchParams).get("password"),password);
        return new Response(null,{status:302,headers:{"set-cookie":site+"=synthetic; Secure; HttpOnly"}});
      }
      const request = new Request(url,init);
      assert.equal(url.pathname,"/api/health");
      assert.equal(request.headers.get("cookie"),"authjs.session-token=example; "+site+"=synthetic");
      assert.equal(request.headers.get("x-actor-id"),null);
      assert.equal(request.headers.get("authorization"),null);
      const expected = await requestSignature(key,"service.health",request.headers.get("x-terraqo-signed-at")!,request,new ArrayBuffer(0));
      assert.equal(request.headers.get("x-terraqo-signature"),expected);
      const headers = new Headers();
      headers.append("set-cookie",site+"=must-not-reach-browser; Secure");
      headers.append("set-cookie","authjs.csrf-token=example; Secure");
      return new Response("ok",{headers});
    };
    const response = await forwardCapability(new Request(webOrigin+"/api/health",{headers:{cookie:"other=test; authjs.session-token=example","x-actor-id":"ignored"}}));
    assert.equal(response.status,200);
    assert.equal(await response.text(),"ok");
    assert.deepEqual(response.headers.getSetCookie(),["authjs.csrf-token=example; Secure"]);
    assert.equal(response.headers.get("cache-control"),"private, no-store");
    assert.equal((await forwardCapability(new Request(webOrigin+"/api/internal/capability/views/admin-shell"))).status,404);
    assert.equal(calls,2);
    const trace = "8c8cb09d-77bd-4c13-9073-1083881698e7";
    const mediaRequest = new Request(webOrigin + "/api/public/cv/persona/trabajos/caso/media/archivo");
    for (const [stage, allowed] of [["blob-read",true],["unexpected-detail",false]] as const) {
      globalThis.fetch = async () => new Response(null, { status:500, headers:{
        "x-terraqo-media-stage":stage, "x-terraqo-media-trace":trace, "x-private-token":"synthetic",
      }});
      const result = await forwardCapability(mediaRequest);
      assert.equal(result.status,500);
      assert.equal(result.headers.get("x-terraqo-media-stage"),allowed ? stage : null);
      assert.equal(result.headers.get("x-terraqo-media-trace"),allowed ? trace : null);
      assert.equal(result.headers.get("x-private-token"),null);
    }
  } finally {
    globalThis.fetch = savedFetch;
    if (mode === undefined) delete process.env.TERRAQO_CAPABILITY_MODE; else process.env.TERRAQO_CAPABILITY_MODE=mode;
  }
  console.log("PASS gateway signs operations, separates cookies and rejects caller-supplied identity");
}
void main();
