import { headers } from "next/headers";
import { CommerceShell } from "@/components/commerce-shell";
import { TerraqoPublicFooter } from "@/components/terraqo/terraqo-public-footer";
import { TerraqoPublicHeader } from "@/components/terraqo/terraqo-public-header";

export default async function CommerceLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  // The isolated portal owns its complete shell. Avoid constructing public
  // header/footer trees before the authenticated PortalLayout renders it.
  if (process.env.TERRAQO_CAPABILITY_MODE === "web" &&
      requestHeaders.get("x-terraqo-pathname") === "/portal/accesos") return <>{children}</>;
  const forceBare = requestHeaders.get("x-terraqo-surface") === "portal";

  return (
    <CommerceShell
      header={<TerraqoPublicHeader />}
      darkHeader={<TerraqoPublicHeader tone="dark" />}
      footer={<TerraqoPublicFooter />}
      forceBare={forceBare}
    >
      {children}
    </CommerceShell>
  );
}
