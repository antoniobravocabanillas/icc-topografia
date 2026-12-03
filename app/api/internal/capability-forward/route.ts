import { forwardCapability } from "@/lib/capability/gateway";
import { boundedBody, operationFor, webOrigin } from "@/lib/capability/transport";

async function handler(request: Request) {
  const path = request.headers.get("x-terraqo-forward-path") ?? "";
  if (!path.startsWith("/api/") || path.startsWith("/api/internal/") || !operationFor(request.method, path)) return new Response(null, {status:404});
  const body = await boundedBody(request);
  if (!body) return new Response(null, {status:413});
  return forwardCapability(new Request(webOrigin + path + new URL(request.url).search, {
    headers: request.headers, method: request.method, body: request.method === "GET" ? undefined : body,
  }));
}
export { handler as GET, handler as POST, handler as PATCH, handler as DELETE };
