import "server-only";
import type { ViewResult } from "./s24-view-contract";

/** Transport authentication is enforced before routing; loaders reauthenticate the user. */
export async function capabilityViewResponse<T>(load: () => Promise<ViewResult<T>>): Promise<Response> {
  const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };
  if (process.env.TERRAQO_CAPABILITY_MODE !== "service")
    return new Response("Recurso no disponible.", { status: 404, headers });
  return Response.json(await load(), { headers });
}
