import { publicViews } from "@/lib/server/capability/public-views";
import { encodeDates, type PublicOperation } from "@/lib/capability/public-view-client";

export async function GET(request: Request, {params}: { params: Promise<{operation:string;username:string}> }) {
  if (process.env.TERRAQO_CAPABILITY_MODE !== "service") return new Response(null,{status:404});
  const { operation, username } = await params;
  const selector = new URL(request.url).searchParams.get("selector") ?? "";
  if (!/^[\w-]{1,160}$/.test(username) || !/^[\w-]{0,160}$/.test(selector) || !Object.hasOwn(publicViews,operation)) return new Response(null,{status:404});
  const data = await publicViews[operation as PublicOperation](username,selector);
  return new Response(encodeDates(data),{headers:{"content-type":"application/json","cache-control":"private, no-store"}});
}
