import { headers } from "next/headers";
import { forwardCapability } from "./gateway";
import { webOrigin, operationFor } from "./transport";

export async function getCapabilityView(path: string): Promise<Response> {
  const url = new URL(path, webOrigin);
  if (url.origin !== webOrigin || !operationFor("GET", url.pathname)?.startsWith("dto.")) return new Response(null, { status: 404 });
  const cookie = (await headers()).get("cookie") ?? "";
  return forwardCapability(new Request(url, { headers: { cookie } }), true);
}
