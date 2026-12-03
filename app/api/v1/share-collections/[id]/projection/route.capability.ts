import * as business from "./route";
import { privateOperation } from "@/lib/capability/private-operation";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export const POST = privateOperation<Context>(business.POST);
export const DELETE = privateOperation<Context>(business.DELETE);
