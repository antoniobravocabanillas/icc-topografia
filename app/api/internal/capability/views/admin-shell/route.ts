import { capabilityViewResponse } from "@/lib/capability/view-response";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const pathname = new URL(request.url).searchParams.get("pathname");
  // The isolated renderer only admits the publication console. Other admin
  // navigation cannot expand the signed transport's business scope.
  if (pathname !== "/admin/publicaciones")
    return new Response("Recurso no disponible.", { status: 404, headers: { "Cache-Control": "private, no-store" } });
  return capabilityViewResponse(async () =>
    (await import("@/lib/server/capability/s24-admin-shell")).loadAdminShellView(pathname));
}
