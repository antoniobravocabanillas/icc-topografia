import { EvaluationGrantAction } from "@/components/terraqo/evaluation-grant-action";
import { SelectionAccessRequestForm } from "@/components/terraqo/selection-access-request-form";
import { selectionAccessRequestsEnabled } from "@/lib/terraqo/selection-access-request";
import { SelectionAccessBoundary } from "@/components/terraqo/selection-access-boundary";
import { selectionAccessSnapshot } from "@/lib/server/selection-access-snapshot";
import { SharedSelectionView, selectionRecordIndex } from "@/components/terraqo/shared-selection-view";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { getGrantedCollection, ScopedSharingError } from "@/lib/terraqo/scoped-sharing";

export const dynamic = "force-dynamic";

export default async function GrantedSelectionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ registro?: string | string[] }> }) {
  if (process.env.TERRAQO_SCOPED_SHARING_V1 !== "true") notFound();
  const { id } = await params;
  const query = await searchParams;
  const basePath = `/portal/selecciones/${encodeURIComponent(id)}`;
  const requested = typeof query.registro === "string" ? `${basePath}?registro=${encodeURIComponent(query.registro)}` : basePath;
  const session = await auth();
  if (!session?.user?.id || !session.user.email) redirect(`/cuenta?callbackUrl=${encodeURIComponent(requested)}`);
  const selection = await getGrantedCollection({ userId: session.user.id, collectionId: id }).catch((error) => {
    if (error instanceof ScopedSharingError && error.status === 404) {
      if (selectionAccessRequestsEnabled()) return null;
      notFound();
    }
    throw error;
  });
  if (!selection) return <section className="rounded-xl border border-[#294057] bg-[#07111e] p-6 text-white"><h1 className="text-xl font-semibold">Esta selección no está disponible.</h1><SelectionAccessRequestForm target={{ targetType: "collection", target: id }} returnPath={requested} /></section>;
  const recordIndex = selectionRecordIndex(query.registro, selection.items.length);
  if (recordIndex === -1) notFound();
  const { fingerprint } = selectionAccessSnapshot(selection);
  return <SelectionAccessBoundary key={fingerprint} requestTarget={selectionAccessRequestsEnabled() ? { targetType: "collection", target: id } : undefined} endpoint={`/api/v1/shared-selections/${encodeURIComponent(id)}`} fingerprint={fingerprint} expiresAt={selection.expiresAt.toISOString()} returnPath={requested}>{selection.evaluationGrants.map(grant => <EvaluationGrantAction key={grant.id} grant={grant} />)}<SharedSelectionView selection={selection} basePath={basePath} recordIndex={recordIndex} /></SelectionAccessBoundary>;
}
