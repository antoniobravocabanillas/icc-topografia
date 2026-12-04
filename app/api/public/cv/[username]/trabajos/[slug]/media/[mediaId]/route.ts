import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { getWorklogEvidenceStore } from "@/lib/server/media";
import { publicWorkCase } from "@/lib/terraqo/public-work-case";

export const dynamic = "force-dynamic";

// Explicit diagnostic vocabulary: never log exception messages, URLs or metadata.
const diagnosticCodes = new Set([
  "P1000", "P1001", "P1002", "P1008", "P1017", "P2010", "P2024", "P2028", "P2034",
  "42501", "53300", "57014", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
]);

function diagnosticCode(error: unknown): string {
  try {
    let current = error;
    for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
      const row = current as Record<string, unknown>;
      if (typeof row.code === "string" && diagnosticCodes.has(row.code)) return row.code;
      const meta = row.meta;
      if (meta && typeof meta === "object") {
        const code = (meta as Record<string, unknown>).code;
        if (typeof code === "string" && diagnosticCodes.has(code)) return code;
      }
      current = row.cause;
    }
  } catch {
    // Even unusual thrown objects must not escape the sanitized failure boundary.
  }
  return "UNKNOWN";
}

export async function GET(
  _: Request,
  {
    params,
  }: {
    params: Promise<{ username: string; slug: string; mediaId: string }>;
  },
) {
  let stage = "pre-authorization";
  const missing = () =>
    new Response(null, {
      status: 404,
      headers: { "Cache-Control": "private, no-store" },
    });
  try {
    const { username, slug, mediaId } = await params;
    async function permitted() {
      const work = await publicWorkCase(username, slug);
      return work?.items.some((item) =>
        item.media.some((media) => media.id === mediaId),
      );
    }
    if (!(await permitted())) return missing();
    stage = "media-lookup";
    const media = await prisma.terraqoWorklogMedia.findFirst({
      where: { id: mediaId, contentType: "image/webp" },
      select: { storageKey: true },
    });
    if (!media) return missing();
    stage = "blob-read";
    const entry = await getWorklogEvidenceStore().getWithMetadata(
      media.storageKey,
      { type: "arrayBuffer" },
    );
    if (!entry) return missing();
    // Recheck publication after storage I/O so revocation cannot release bytes.
    stage = "post-authorization";
    if (!(await permitted())) return missing();
    stage = "response";
    // The projection includes these pixels, not the owner's source filename.
    return new Response(entry.data, {
      headers: {
        "Content-Type": "image/webp",
        "Content-Disposition": "inline",
        "Cache-Control": "private, no-store, no-transform",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (process.env.TERRAQO_CAPABILITY_MODE !== "service") throw error;
    const headers = new Headers({ "Cache-Control": "private, no-store" });
    // Correlation is generated here, never taken from untrusted request input.
    const trace = randomUUID();
    console.error({ stage, trace, code: diagnosticCode(error) });
    headers.set("x-terraqo-media-stage", stage);
    headers.set("x-terraqo-media-trace", trace);
    return new Response(null, { status: 500, headers });
  }
}
