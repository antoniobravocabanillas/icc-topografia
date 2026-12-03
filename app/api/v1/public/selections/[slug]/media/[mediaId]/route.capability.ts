import * as business from "./route";
import { privateOperation } from "@/lib/capability/private-operation";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ slug: string; mediaId: string }> };
export const GET = privateOperation<Context>(business.GET);
