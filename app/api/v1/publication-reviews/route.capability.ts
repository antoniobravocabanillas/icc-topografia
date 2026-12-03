import * as business from "./route";
import { privateOperation } from "@/lib/capability/private-operation";

export const dynamic = "force-dynamic";
type Context = { params: Promise<Record<string, never>> };
export const GET = privateOperation<Context>(business.GET);
export const POST = privateOperation<Context>(business.POST);
export const PATCH = privateOperation<Context>(business.PATCH);
export const DELETE = privateOperation<Context>(business.DELETE);
