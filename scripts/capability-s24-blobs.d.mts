import type { getStore } from "@netlify/blobs";
export type CapabilityBlobManifest = {
  siteId: string; branch: string; store: string; candidate: string; runId: string; ownerId: string;
  mediaVersion: number; state: "preparing" | "prepared" | "cleaning" | "cleaned";
  assets: { key: string; size: number; sha256: string }[];
  readback?: { key: string; status: "absent" | "foreign" | "verified" | "changed" }[];
};
export function blobOperation(command: "prepare" | "inspect" | "cleanup", options: {
  dir: string; store: ReturnType<typeof getStore>; candidate: string | undefined; expectedRun: string | undefined;
}): Promise<CapabilityBlobManifest>;
export function confirmCandidate(requested: string | undefined, git: (args: string[]) => string): string;
export function confirmSite(site: unknown): void;
