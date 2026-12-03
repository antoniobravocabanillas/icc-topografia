import { capabilityViewResponse } from "@/lib/capability/view-response";
export const dynamic = "force-dynamic";
export async function GET() {
  return capabilityViewResponse(async () => {
    const result = await (await import("@/lib/server/capability/s24-portal-shell")).loadPortalShellView();
    if (result.kind === "data" && !result.data.currentUserId)
      return { kind: "redirect", location: "/cuenta?callbackUrl=%2Fportal%2Faccesos" } as const;
    return result;
  });
}
