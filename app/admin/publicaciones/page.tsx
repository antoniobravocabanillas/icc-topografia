import { PublicationReviewConsole } from "@/components/terraqo/publication-review-console";
import { resolveCapabilityView } from "@/lib/capability/resolve-view";
import { s24ViewPaths } from "@/lib/capability/s24-view-contract";

export const dynamic = "force-dynamic";
export default async function PublicationReviewsPage() {
  const { reviews } = await resolveCapabilityView(s24ViewPaths.publicationReviews,
    async () => (await import("@/lib/server/capability/s24-page-views")).loadPublicationReviewsView());
  return <PublicationReviewConsole canReview reviews={reviews} />;
}
