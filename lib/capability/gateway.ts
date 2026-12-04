import { boundedBody, forwardedHeaders, operationFor, requestSignature, safeQuery, serviceOrigin, webOrigin } from "./transport";

const denied = (status: number) => new Response(null, { status, headers: { "cache-control": "private, no-store" } });
const cookiePattern = /^(?:__Secure-|__Host-)?(?:authjs|next-auth)\.(?:session-token(?:\.\d+)?|csrf-token|callback-url)$/;

function sessionCookies(headers: Headers) {
  const kept = (headers.get("cookie") ?? "").split(";").map(value => value.trim())
    .filter(value => cookiePattern.test(value.split("=", 1)[0]));
  return kept.join("; ");
}

const siteId = "3f04600d-561a-4843-a662-82cb417d1170";
let platformSession: {cookie:string; until:number} | undefined;
async function platformCookie(password: string) {
  if (platformSession && platformSession.until > Date.now()) return platformSession.cookie;
  const result = await fetch(serviceOrigin + "/", {method:"POST", body:new URLSearchParams({password}), redirect:"manual",cache:"no-store",signal:AbortSignal.timeout(10000)});
  const cookie = result.headers.getSetCookie().map(value=>value.split(";",1)[0]).find(value=>value.startsWith(siteId+"="));
  if (result.status !== 302 || !cookie) throw new Error("Private service unavailable");
  platformSession = {cookie,until:Date.now()+60000};
  return cookie;
}
export async function forwardCapability(request: Request, internal = false): Promise<Response> {
  const mode = process.env.TERRAQO_CAPABILITY_MODE;
  const secret = process.env.TERRAQO_CAPABILITY_TRANSPORT_KEY;
  const password = process.env.TERRAQO_CAPABILITY_SITE_PASSWORD;
  if (mode !== "web" || !secret || !password || process.env.TERRAQO_CAPABILITY_SERVICE_URL !== serviceOrigin ||
      Object.keys(process.env).some(key => /^(?:DATABASE_URL|DIRECT_URL|B5_GATE_DATABASE_URL|AUTH_SECRET|NEXTAUTH_SECRET)$/.test(key)))
    return denied(503);
  const url = new URL(request.url);
  if (url.origin !== webOrigin || !safeQuery(url)) return denied(404);
  const operation = operationFor(request.method, url.pathname);
  if (!operation || operation.startsWith("view.") || operation.startsWith("dto.") !== internal || request.headers.has("next-action")) return denied(404);
  const origin = request.headers.get("origin");
  if (request.method !== "GET" && request.headers.get("sec-fetch-site") === "cross-site") return denied(403);
  if (origin && origin !== webOrigin) return denied(403);
  if (request.method !== "GET" && !origin && request.headers.get("content-type")?.split(";")[0] !== "application/json")
    return denied(403);
  const args = await boundedBody(request);
  if (args === null) return denied(413);
  const headers = new Headers();
  for (const name of forwardedHeaders) {
    const value = name === "cookie" ? sessionCookies(request.headers) : request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has("accept")) headers.set("accept", "*/*");
  const target = new URL(serviceOrigin);
  target.pathname = url.pathname;
  target.search = url.search;
  const timestamp = String(Date.now());
  try {
    const options = { method: request.method, headers, body: request.method === "GET" ? undefined : args, redirect: "manual" as const };
    const signable = new Request(target, options);
    headers.set("x-terraqo-signature", await requestSignature(secret, operation, timestamp, signable, args));
    headers.set("x-terraqo-signed-at", timestamp);
    headers.set("cookie", [headers.get("cookie"), await platformCookie(password)].filter(Boolean).join("; "));
    const upstream = await fetch(target, { ...options, cache: "no-store", signal: AbortSignal.timeout(50_000) });
    const responseHeaders = new Headers();
    for (const name of ["content-type", "content-disposition", "vary", "x-content-type-options", "referrer-policy", "x-frame-options"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    if (operation === "case.media" && upstream.status >= 500) {
      const stage = upstream.headers.get("x-terraqo-media-stage") ?? "";
      const trace = upstream.headers.get("x-terraqo-media-trace") ?? "";
      if (/^(pre-authorization|media-lookup|blob-read|post-authorization|response)$/.test(stage) &&
          /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(trace)) {
        responseHeaders.set("x-terraqo-media-stage", stage);
        responseHeaders.set("x-terraqo-media-trace", trace);
      }
    }
    responseHeaders.set("cache-control", "private, no-store");
    for (const cookie of upstream.headers.getSetCookie()) {
      if (cookiePattern.test(cookie.split("=", 1)[0]) && !/;\s*domain=/i.test(cookie))
        responseHeaders.append("set-cookie", cookie);
    }
    const location = upstream.headers.get("location");
    if (location) {
      const destination = new URL(location, target);
      if (![serviceOrigin, webOrigin].includes(destination.origin)) return denied(502);
      responseHeaders.set("location", webOrigin + destination.pathname + destination.search + destination.hash);
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return denied(503);
  }
}
