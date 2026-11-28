import { SelectionAccessBoundary } from "@/components/terraqo/selection-access-boundary";

export default async function AccessRecoveryFixture({ searchParams }: {
  searchParams: Promise<{ expires?: string }>;
}) {
  const { expires } = await searchParams;
  return <main className="p-4">
    <SelectionAccessBoundary endpoint="/api/synthetic/access" fingerprint="allowed-v1"
      expiresAt={expires} returnPath="/access-recovery">
      <h1>Identidad privada sintética</h1>
      <p>Material autorizado sintético</p>
    </SelectionAccessBoundary>
  </main>;
}
