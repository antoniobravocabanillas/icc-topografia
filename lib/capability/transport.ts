import { matchS24Read } from "./s24-read-contract";

export const webOrigin = "https://terraqo-s24-isolated-20261201.netlify.app";
export const serviceOrigin = "https://terraqo-s24-cap-svc-20261203.netlify.app";

type Route = readonly [string, RegExp, string];
const routes: Route[] = [
  ["GET", /^\/api\/internal\/capability\/views\/public-cv\/(seo|summary|archive|cases|case)\/[\w-]{1,160}$/, "dto.public-cv"],
  ["GET", /^\/api\/internal\/capability\/views\/(portal-shell|admin-shell|access-inventory|publication-reviews)$/, "dto.operator"],
  ["GET", /^\/api\/health$/, "service.health"],
  ["GET", /^\/api\/auth\/csrf$/, "session.csrf"],
  ["POST", /^\/api\/auth\/callback\/credentials$/, "session.sign-in"],
  ["POST", /^\/api\/auth\/signout$/, "session.sign-out"],
  ["GET", /^\/api\/auth\/session$/, "session.read"],
  ["POST", /^\/api\/v1\/publication-reviews$/, "review.request"],
  ["PATCH", /^\/api\/v1\/publication-reviews$/, "review.decide"],
  ["DELETE", /^\/api\/v1\/publication-reviews$/, "review.revoke"],
  ["POST", /^\/api\/v1\/share-collections\/[\w-]{1,160}\/grants$/, "grant.issue"],
  ["DELETE", /^\/api\/v1\/share-collections\/[\w-]{1,160}\/grants$/, "grant.revoke"],
  ["DELETE", /^\/api\/v1\/share-collections\/[\w-]{1,160}\/projection$/, "selection.withdraw"],
  ["POST", /^\/api\/v1\/share-collections\/[\w-]{1,160}\/projection$/, "selection.publish"],
  ["POST", /^\/api\/v1\/evaluation-dossiers\/[\w-]{1,160}\/sources$/, "dossier.attach"],
  ["GET", /^\/api\/v1\/profiles\/[\w-]{1,160}\/evidence$/, "evidence.list"],
  ["GET", /^\/api\/v1\/profiles\/[\w-]{1,160}\/evidence\/activity$/, "evidence.calendar"],
  ["GET", /^\/api\/public\/cv\/[\w-]{1,160}\/worklogs\/[\w-]{1,160}$/, "evidence.media"],
  ["GET", /^\/api\/public\/cv\/[\w-]{1,160}\/trabajos\/paginas\/(?:resumen|inicio|desde-[a-zA-Z0-9_-]{1,160})$/, "case.list"],
  ["GET", /^\/api\/public\/cv\/[\w-]{1,160}\/trabajos\/[\w-]{1,160}$/, "case.read"],
  ["GET", /^\/api\/public\/cv\/[\w-]{1,160}\/trabajos\/[\w-]{1,160}\/media\/[\w-]{1,160}$/, "case.media"],
  ["GET", /^\/admin\/publicaciones$/, "view.review-console"],
  ["GET", /^\/portal\/accesos$/, "view.grant-inventory"],
  ["GET", /^\/cv\/[\w-]{1,160}$/, "view.public-profile"],
  ["GET", /^\/cv\/[\w-]{1,160}\/evidencias(?:\/[\w-]{1,160})?$/, "view.public-evidence"],
  ["GET", /^\/cv\/[\w-]{1,160}\/trabajos(?:\/[\w-]{1,160})?$/, "view.public-case"],
];

export function operationFor(method: string, path: string) {
  return matchS24Read(method, path)?.operation
    ?? routes.find(([verb, pattern]) => verb === method && pattern.test(path))?.[2] ?? null;
}

// Only immutable build resources and public artwork may bypass business dispatch.
export function isPublicAsset(path: string) {
  return !path.includes("..") && /^(?:\/_next\/static\/|\/brand\/|\/images\/|\/fonts\/)[a-zA-Z0-9_./@()[\]%-]+\.(?:js|css|woff2?|png|svg|jpe?g|webp|ico|avif)$/.test(path)
    && !/%(?!5B|5D|28|29|40)/i.test(path);
}

export const forwardedHeaders = [
  "accept", "content-type", "cookie", "origin", "idempotency-key", "x-auth-return-redirect",
] as const;

export function safeQuery(url: URL) {
  if (url.search.length > 4096) return false;
  for (const key of url.searchParams.keys()) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(key) && key !== "_rsc") return false;
    if (/^(?:next|middleware|netlify)/i.test(key)) return false;
  }
  return true;
}

const encoder = new TextEncoder();
function hexadecimal(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function requestSignature(secret: string, operation: string, time: string, request: Request, body: ArrayBuffer) {
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error("Invalid transport configuration");
  const url = new URL(request.url);
  // Next and the CDN may negotiate Accept or add routing headers. The
  // private service handles JSON and binary APIs only. Bind every input that
  // selects identity, authorization, content parsing or mutation semantics.
  const authCookies = (request.headers.get("cookie") ?? "").split(";").map(part => part.trim())
    .filter(part => /^(?:__Secure-|__Host-)?(?:authjs|next-auth)\.(?:session-token(?:\.\d+)?|csrf-token|callback-url)=/.test(part)).sort();
  const mutation = request.method !== "GET";
  const semanticHeaders = mutation ? ["origin","content-type","idempotency-key","x-auth-return-redirect"].map(name => request.headers.get(name) ?? "") : [];
  const envelope = JSON.stringify([3, webOrigin, serviceOrigin, operation, time, request.method, url.pathname,
    [...url.searchParams.entries()], authCookies, semanticHeaders, hexadecimal(await crypto.subtle.digest("SHA-256", body))]);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hexadecimal(await crypto.subtle.sign("HMAC", key, encoder.encode(envelope)));
}

export function isValidSignature(actual: string, expected: string) {
  if (!/^[a-f0-9]{64}$/.test(actual) || expected.length !== 64) return false;
  let different = 0;
  for (let i = 0; i < 64; i++) different |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return different === 0;
}

export async function boundedBody(request: Request): Promise<ArrayBuffer | null> {
  const limit = 64 * 1024;
  if (Number(request.headers.get("content-length") ?? 0) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const result = new Uint8Array(limit);
  let used = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return result.buffer.slice(0, used);
      if (used + chunk.value.length > limit) { await reader.cancel(); return null; }
      result.set(chunk.value, used);
      used += chunk.value.length;
    }
  } finally { reader.releaseLock(); }
}
