import { NextRequest } from "next/server";
import { boundedBody, isValidSignature, operationFor, requestSignature, safeQuery, serviceOrigin } from "./transport";

export function privateOperation<C>(run: (request: NextRequest, context: C) => Response | Promise<Response>) {
  return async (request: NextRequest, context: C): Promise<Response> => {
    const url = new URL(request.url);
    const op = operationFor(request.method, url.pathname);
    const time = request.headers.get("x-terraqo-signed-at") ?? "";
    const key = process.env.TERRAQO_CAPABILITY_TRANSPORT_KEY ?? "";
    const reject = () => new Response(null, {status:404, headers:{"cache-control":"private, no-store"}});
    if (process.env.TERRAQO_CAPABILITY_MODE !== "service" || url.origin !== serviceOrigin ||
        !op || op.startsWith("view.") || !safeQuery(url) || request.headers.has("next-action") ||
        !/^\d{13}$/.test(time) || Math.abs(Date.now()-Number(time)) > 30000 || !/^[a-f0-9]{64}$/.test(key)) return reject();
    const body = await boundedBody(request.clone());
    if (!body || !isValidSignature(request.headers.get("x-terraqo-signature") ?? "", await requestSignature(key,op,time,request,body))) return reject();
    return run(request, context);
  };
}
