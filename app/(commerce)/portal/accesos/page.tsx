import { AccessInventory } from "@/components/terraqo/access-inventory";
import { resolveCapabilityView } from "@/lib/capability/resolve-view";
import { s24ViewPaths } from "@/lib/capability/s24-view-contract";

export const dynamic = "force-dynamic";
export const metadata = { title: "Accesos y permisos | Terraqo", robots: { index: false, follow: false } };
export default async function AccessPage() {
  const { collections } = await resolveCapabilityView(s24ViewPaths.accessInventory,
    async () => (await import("@/lib/server/capability/s24-page-views")).loadAccessInventoryView());
  return <AccessInventory key={collections.map(row => `${row.id}:${row.version}`).join("|")} collections={collections} />;
}
