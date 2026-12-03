import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { privateOperation } from "../lib/capability/private-operation";
import { operationFor, requestSignature, serviceOrigin } from "../lib/capability/transport";

async function main() {
  const key = randomBytes(32).toString("hex");
  process.env.TERRAQO_CAPABILITY_TRANSPORT_KEY = key;
  process.env.TERRAQO_CAPABILITY_MODE = "service";
  let calls = 0;
  const handle = privateOperation(async () => { calls++; return new Response(null,{status:204}); });
  const url = serviceOrigin + "/api/health";
  const time = String(Date.now());
  const request = new NextRequest(url,{headers:{cookie:"authjs.session-token=synthetic"}});
  const op = operationFor("GET", "/api/health")!;
  const signature = await requestSignature(key, op,time,request,new ArrayBuffer(0));
  request.headers.set("x-terraqo-signature",signature);
  request.headers.set("x-terraqo-signed-at",time);
  assert.equal((await handle(request,{})).status,204);
  for (const [name,value] of [["cookie","authjs.session-token=other"],["x-terraqo-signed-at","0"],["x-terraqo-signature","invalid"],["next-action","invalid"]]) {
    const headers = new Headers(request.headers); headers.set(name,value);
    assert.equal((await handle(new NextRequest(url,{headers}),{})).status,404);
  }
  assert.equal((await handle(new NextRequest(serviceOrigin+"/api/admin/users",{headers:request.headers}),{})).status,404);
  assert.equal((await handle(new NextRequest(url),{})).status,404);
  assert.equal(calls,1);
  console.log("PASS signed operation, session binding, route limits, expiry and unsigned rejection");
}
void main();
