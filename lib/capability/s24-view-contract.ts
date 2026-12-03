import type { ComponentProps } from "react";
import type { PortalShell } from "@/components/portal/portal-shell";
import type { AdminNavigation } from "@/components/admin/admin-navigation";
import type { AccessCollection } from "@/components/terraqo/access-inventory";
import type { PublicationReviewView } from "@/components/terraqo/publication-review-console";

export type ViewResult<T> = { kind: "data"; data: T } | { kind: "redirect"; location: string } | { kind: "not-found" };
export type PortalShellView = Omit<ComponentProps<typeof PortalShell>, "children">;
export type AdminShellView =
  | { surface: "global"; requestedPath: string | null }
  | { surface: "workspace"; navigation: ComponentProps<typeof AdminNavigation>; showAttention: boolean; writingAssistantEnabled: boolean };
export type AccessInventoryView = { collections: AccessCollection[] };
export type PublicationReviewsView = { reviews: PublicationReviewView[] };

export const s24ViewPaths = {
  portalShell: "/api/internal/capability/views/portal-shell",
  adminShell: "/api/internal/capability/views/admin-shell",
  accessInventory: "/api/internal/capability/views/access-inventory",
  publicationReviews: "/api/internal/capability/views/publication-reviews",
} as const;
