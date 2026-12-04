import { matchesCapabilitySite } from "./site-identity";
import { NextRequest } from "next/server";
import { boundedBody, isValidSignature, operationFor, requestSignature, safeQuery, serviceOrigin } from "./transport";

export function privateOperation<C>(run: (request: NextRequest, context: C) => Response | Promise<Response>) {
  return async (request: NextRequest, context: C): Promise<Response> => {
    const url = new URL(request.url);
    const op = operationFor(request.method, url.pathname);
    const time = request.headers.get("x-terraqo-signed-at") ?? "";
    const key = process.env.TERRAQO_CAPABILITY_TRANSPORT_KEY ?? "";
    const reject = (reason: string) => {
      const headers = new Headers({"cache-control":"private, no-store"});
      if (url.pathname === "/api/health") headers.set("x-terraqo-capability-check","handler-"+reason);
      return new Response(null,{status:404,headers});
    };
    if (process.env.TERRAQO_CAPABILITY_MODE !== "service") return reject("mode");
    if (!matchesCapabilitySite(request, serviceOrigin, "3f04600d-561a-4843-a662-82cb417d1170")) return reject("origin");
    if (!op || op.startsWith("view.") || !safeQuery(url) || request.headers.has("next-action")) return reject("operation");
    if (!/^\d{13}$/.test(time) || Math.abs(Date.now()-Number(time)) > 30000) return reject("time");
    if (!/^[a-f0-9]{64}$/.test(key)) return reject("config");
    const body = await boundedBody(request.clone());
    if (!body || !isValidSignature(request.headers.get("x-terraqo-signature") ?? "", await requestSignature(key,op,time,request,body))) return reject("signature");
    return run(request, context);
  };
}
