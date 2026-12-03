import "server-only";
import type { Role } from "@prisma/client";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { allowedAdminRoles, getAdminNavigation } from "@/lib/admin-navigation";
import { getAdminWorkspaceOptions, getWorkspaceForUser, hasWorkspaceAdminAccess } from "@/lib/terraqo/workspace-access";
import { resolveWorkspaceVisualIdentity } from "@/lib/terraqo/workspace-visual-identity";
import type { AdminShellView, ViewResult } from "@/lib/capability/s24-view-contract";

export async function loadAdminShellView(requestedPath: string | null): Promise<ViewResult<AdminShellView>> {
  const session = await auth();
  const adminCallbackUrl = requestedPath?.startsWith("/admin") ? requestedPath : "/admin";
  if (!session?.user) return { kind: "redirect", location: `/cuenta?callbackUrl=${encodeURIComponent(adminCallbackUrl)}` };
  const role = session.user.role as Role | undefined;
  if (!role || !allowedAdminRoles.has(role)) return { kind: "redirect", location: "/" };
  if (requestedPath?.startsWith("/admin/terraqo")) {
    const actor = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
    if (actor?.role !== "SUPER_ADMIN") return { kind: "redirect", location: "/admin" };
    return { kind: "data", data: { surface: "global", requestedPath } };
  }
  if (!(await hasWorkspaceAdminAccess(session.user.id, role))) {
    return { kind: "redirect", location: "/cuenta?error=workspace-access" };
  }
  const activeWorkspace = await getWorkspaceForUser(session.user.id, role);
  if (!activeWorkspace) return { kind: "redirect", location: "/cuenta?error=workspace-access" };
  const [workspaceOptions, modules, workspaceBranding] = await Promise.all([
    getAdminWorkspaceOptions(session.user.id, role),
    prisma.terraqoWorkspaceModule.findMany({ where: { workspaceId: activeWorkspace.id, active: true }, select: { code: true } }),
    prisma.terraqoWorkspace.findUnique({
      where: { id: activeWorkspace.id },
      select: {
        name: true,
        brandName: true,
        logoUrl: true,
        settings: true,
        subscriptions: {
          where: { status: { in: ["TRIALING", "ACTIVE"] } },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { tier: true }
        }
      }
    })
  ]);
  const navItems = getAdminNavigation(role, modules.map((module) => module.code))
    .filter((item) => item.href !== "/admin/workspace/miembros" || process.env.TERRAQO_WORKSPACE_INVITATIONS_V1 === "true")
    .filter((item) => item.href !== "/admin/necesidades" || process.env.TERRAQO_DISCOVERY_NEEDS_V1 === "true")
    .filter((item) => item.href !== "/admin/publicaciones" || process.env.TERRAQO_WORKSPACE_PUBLICATION_V1 === "true")
    .map(({ group, label, href, icon }) => ({ group, label, href, icon }));
  const workspaceDisplayName = workspaceBranding?.brandName?.trim() || workspaceBranding?.name || activeWorkspace.name;
  const visualIdentity = resolveWorkspaceVisualIdentity(workspaceBranding?.settings);

  return { kind: "data", data: { surface: "workspace", navigation: {
    items: navItems, workspaceName: "Terraqo Workspace", panelName: `Panel ${workspaceDisplayName}`,
    brandName: workspaceDisplayName, logoUrl: workspaceBranding?.logoUrl,
    planTier: workspaceBranding?.subscriptions[0]?.tier || "FREE", visualIdentity,
    email: session.user.email ?? "Usuario Terraqo", role, activeWorkspaceId: activeWorkspace.id, workspaceOptions,
  }, showAttention: navItems.some(item => item.href === "/admin/chat"),
    writingAssistantEnabled: modules.some(module => module.code === "AI_WRITING_ASSISTANT") } };
}
