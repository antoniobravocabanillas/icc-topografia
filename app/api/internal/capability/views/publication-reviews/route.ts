import { capabilityViewResponse } from "@/lib/capability/view-response";
export const dynamic = "force-dynamic";
export async function GET() {
  return capabilityViewResponse(async () =>
    (await import("@/lib/server/capability/s24-page-views")).loadPublicationReviewsView());
}
