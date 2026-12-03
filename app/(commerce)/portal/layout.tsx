import type { ReactNode } from "react";
import { PortalShell } from "@/components/portal/portal-shell";
import { SessionPresence } from "@/components/auth/session-presence";
import { resolveCapabilityView } from "@/lib/capability/resolve-view";
import { s24ViewPaths } from "@/lib/capability/s24-view-contract";

export const dynamic = "force-dynamic";
export default async function PortalLayout({ children }: { children: ReactNode }) {
  const view = await resolveCapabilityView(s24ViewPaths.portalShell,
    async () => (await import("@/lib/server/capability/s24-portal-shell")).loadPortalShellView());
  return <><SessionPresence /><PortalShell {...view}>{children}</PortalShell></>;
}
