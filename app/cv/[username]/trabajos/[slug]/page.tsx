import { publicView } from "@/lib/capability/public-view-client";
import { notFound } from "next/navigation";
import { PublicWorkCaseView } from "@/components/terraqo/public-cv-work-cases";

export const dynamic = "force-dynamic";
export default async function WorkCasePage({
  params,
}: {
  params: Promise<{ username: string; slug: string }>;
}) {
  const { username, slug } = await params;
  const work = await publicView("case", username, slug);
  if (!work) notFound();
  return <PublicWorkCaseView username={username} work={work} />;
}
