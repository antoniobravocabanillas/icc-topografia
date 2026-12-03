import type { publicViews } from "@/lib/server/capability/public-views";
import { getCapabilityView } from "./view-client";

export type PublicOperation = keyof typeof publicViews;
export function encodeDates(value: unknown) {
  return JSON.stringify(value, function (key, item) {
    return this[key] instanceof Date ? { "$terraqoDate": this[key].toISOString() } : item;
  });
}
export async function publicView<K extends PublicOperation>(operation: K, username: string, selector = ""): Promise<Awaited<ReturnType<typeof publicViews[K]>>> {
  if (process.env.TERRAQO_CAPABILITY_MODE !== "web") {
    const { publicViews: loaders } = await import("@/lib/server/capability/public-views");
    return await loaders[operation](username, selector) as Awaited<ReturnType<typeof publicViews[K]>>;
  }
  const path = "/api/internal/capability/views/public-cv/" + operation + "/" + encodeURIComponent(username) + (selector ? "?selector=" + encodeURIComponent(selector) : "");
  const res = await getCapabilityView(path);
  if (!res.ok) throw new Error("Public view service unavailable");
  return JSON.parse(await res.text(), (_, item) => item && typeof item === "object" && Object.keys(item).length === 1 && typeof item.$terraqoDate === "string" ? new Date(item.$terraqoDate) : item);
}
