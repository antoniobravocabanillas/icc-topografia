import { isolatedNativeFunctionResponse } from "../../lib/capability/native-function-guard";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";

const payloadSchema = z.object({ jobId: z.string().min(10).max(80) }).strict();

function authorized(request: Request) {
  const expected = process.env.EVIDENCE_ANALYSIS_DISPATCH_SECRET?.trim();
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!expected || !supplied) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

const evidenceAnalysisBackground = async (request: Request) => {
  const blocked = isolatedNativeFunctionResponse();
  if (blocked) return blocked;
  if (request.method !== "POST" || !authorized(request)) return;
  const parsed = payloadSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return;
  const { processEvidenceAnalysisJob } = await import("../../lib/terraqo/evidence-analysis");
  await processEvidenceAnalysisJob(parsed.data.jobId);
};

export default evidenceAnalysisBackground;

// No custom memory: this remains compatible with Netlify Starter limits.
export const config = { background: true, method: "POST" };
