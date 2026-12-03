import { z } from "zod";
import { auth } from "@/auth";
import { created, fail, handleApiError, ok, parseJson } from "@/lib/server/api";
import { addGrantedEvaluationSources, DiscoveryNeedsError } from "@/lib/terraqo/discovery-needs";
import { isValidWorklogOperationKey } from "@/lib/terraqo/worklog-create-operation";

const payloadSchema = z.object({
  grantId: z.string().trim().min(1).max(160),
  worklogRevisionIds: z.array(z.string().trim().min(1).max(160)).min(1).max(100),
}).strict();

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (process.env.TERRAQO_DISCOVERY_NEEDS_V1 !== "true" || process.env.TERRAQO_WORKSPACE_PUBLICATION_V1 !== "true"
    || process.env.TERRAQO_SCOPED_SHARING_V1 !== "true")
    return fail("Recurso no disponible.", 404);
  try {
    const session = await auth();
    if (!session?.user?.id) return fail("Sesión requerida.", 401);
    const operationKey = request.headers.get("Idempotency-Key")?.trim();
    if (!isValidWorklogOperationKey(operationKey)) return fail("Clave de reintento inválida.", 400);
    const [{ id }, payload] = await Promise.all([context.params, parseJson(request, payloadSchema)]);
    const result = await addGrantedEvaluationSources({ userId: session.user.id, dossierId: id, operationKey: operationKey!, payload });
    const response = result.replayed ? ok(result) : created(result);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    if (error instanceof DiscoveryNeedsError) return fail(error.message, error.status);
    return handleApiError(error);
  }
}
