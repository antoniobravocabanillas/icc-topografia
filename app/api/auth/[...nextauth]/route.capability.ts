import * as business from "./route";
import { privateOperation } from "@/lib/capability/private-operation";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ nextauth: string[] }> };
export const GET = privateOperation<Context>(business.GET);
export const POST = privateOperation<Context>(business.POST);
