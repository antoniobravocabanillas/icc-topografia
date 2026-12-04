import { matchesCapabilitySite } from "./lib/capability/site-identity";
import { boundedBody, isValidSignature, operationFor, requestSignature, safeQuery, webOrigin, serviceOrigin, isPublicAsset } from "./lib/capability/transport";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const HOSTS = {
  public: "terraqoglobal.com",
  portal: "portal.terraqoglobal.com",
  api: "api.terraqoglobal.com",
  admin: "admin.terraqoglobal.com"
} as const;

function secure(response: NextResponse, request?: NextRequest) {
  const pathname = request?.nextUrl.pathname ?? "";
  const allowsSameOriginPreview =
    pathname.startsWith("/api/terraqo/professional-documents/") ||
    pathname.startsWith("/api/public/workspaces/");

  response.headers.set("X-Frame-Options", allowsSameOriginPreview ? "SAMEORIGIN" : "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", pathname.startsWith("/cotizaciones/") || /^\/api\/quotes\/[^/]+\/pdf$/.test(pathname) ? "no-referrer" : "strict-origin-when-cross-origin");
  return response;
}

function requestHost(request: NextRequest) {
  const forwardedHost = request.headers.get("x-forwarded-host");
  const host = forwardedHost ?? request.headers.get("host") ?? request.nextUrl.hostname;
  return host.split(",")[0]?.trim().split(":")[0]?.toLowerCase() ?? "";
}

function isSharedRoute(pathname: string) {
  return [
    "/api",
    "/cuenta",
    "/registro",
    "/reuniones",
    "/invitacion-workspace",
    "/constancias",
    "/_next",
    "/favicon.ico",
    "/robots.txt",
    "/sitemap.xml",
    "/brand",
    "/images",
    "/fonts"
  ].some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

function redirect(request: NextRequest, pathname: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  return secure(NextResponse.redirect(url, 308), request);
}

function redirectToHost(request: NextRequest, host: string, pathname: string) {
  const url = request.nextUrl.clone();
  url.protocol = "https:";
  url.hostname = host;
  url.port = "";
  url.pathname = pathname;
  return secure(NextResponse.redirect(url, 308), request);
}

function rewrite(request: NextRequest, pathname: string, surface: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-terraqo-surface", surface);
  requestHeaders.set("x-terraqo-pathname", pathname);
  const response = NextResponse.rewrite(url, { request: { headers: requestHeaders } });
  response.headers.set("X-Terraqo-Surface", surface);
  return secure(response, request);
}

export async function middleware(request: NextRequest) {
  const mode = process.env.TERRAQO_CAPABILITY_MODE;
  if (mode === "web" || mode === "service") {
    const url = request.nextUrl;
    const deny = (reason = "route") => new NextResponse(null, {status: 404, headers: {"cache-control":"private, no-store", ...(mode === "service" && url.pathname === "/api/health" ? {"x-terraqo-capability-check":"middleware-"+reason} : {})}});
    const expected = mode === "web" ? webOrigin : serviceOrigin;
    if (!matchesCapabilitySite(request, expected, mode === "web" ? "7b506f91-79df-4df2-a8ae-c9a745b4df36" : "3f04600d-561a-4843-a662-82cb417d1170") || !safeQuery(url) || request.headers.has("next-action")) return deny("origin-or-operation");
    const op = operationFor(request.method, url.pathname);
    if (mode === "web") {
      if (request.method === "GET" && isPublicAsset(url.pathname)) return NextResponse.next();
      if (!op || op.startsWith("dto.")) return deny();
      if (!op.startsWith("view.")) {
        const rewritten = url.clone();
        rewritten.pathname = "/api/internal/capability-forward";
        const forwarded = new Headers(request.headers);
        forwarded.set("x-terraqo-forward-path", url.pathname);
        return NextResponse.rewrite(rewritten, {request:{headers:forwarded}});
      }
    } else {
      if (!op || op.startsWith("view.")) return deny();
      const timestamp = request.headers.get("x-terraqo-signed-at") ?? "";
      const key = process.env.TERRAQO_CAPABILITY_TRANSPORT_KEY ?? "";
      if (!/^\d{13}$/.test(timestamp) || Math.abs(Date.now()-Number(timestamp)) > 30000 || !/^[a-f0-9]{64}$/.test(key)) return deny("time-or-config");
      const body = await boundedBody(request.clone());
      if (!body || !isValidSignature(request.headers.get("x-terraqo-signature") ?? "", await requestSignature(key,op,timestamp,request,body))) return deny("signature");
    }
  }
  const host = requestHost(request);
  const { pathname } = request.nextUrl;

  if (host === HOSTS.public) {
    if (pathname === "/portal" || pathname.startsWith("/portal/")) {
      const cleanPath = pathname.slice("/portal".length) || "/";
      return redirectToHost(request, HOSTS.portal, cleanPath);
    }

    if (pathname === "/cuenta" || pathname.startsWith("/cuenta/") || pathname === "/registro" || pathname.startsWith("/registro/")) {
      return redirectToHost(request, HOSTS.portal, pathname);
    }

    if (pathname === "/admin" || pathname.startsWith("/admin/")) {
      return redirectToHost(request, HOSTS.admin, pathname);
    }
  }

  if (host === HOSTS.portal) {
    // Public content must not be rewritten into authenticated portal pages.
    // /red remains the professional network here; its public nav uses an absolute URL.
    const publicRoutes = ["/plataforma", "/producto", "/automatizacion", "/membresias", "/contacto", "/privacidad", "/terminos", "/legal", "/devoluciones", "/libro-de-reclamaciones", "/cv", "/constancias"];
    if (publicRoutes.some(route => pathname === route || pathname.startsWith(`${route}/`))) {
      return redirectToHost(request, HOSTS.public, pathname);
    }
    if (pathname === "/portal" || pathname.startsWith("/portal/")) {
      const cleanPath = pathname.slice("/portal".length) || "/";
      return redirect(request, cleanPath);
    }

    if (!isSharedRoute(pathname)) {
      const portalPath = pathname === "/" ? "/portal" : `/portal${pathname}`;
      return rewrite(request, portalPath, "portal");
    }
  }

  if (host === HOSTS.admin) {
    if (pathname === "/") {
      return rewrite(request, "/admin/terraqo", "admin");
    }

    const isAdminRoute = pathname === "/admin" || pathname.startsWith("/admin/");
    if (!isAdminRoute && !isSharedRoute(pathname)) {
      return redirect(request, "/");
    }
  }

  if (host === HOSTS.api) {
    if (pathname === "/") {
      return rewrite(request, "/api/health", "api");
    }

    if (!pathname.startsWith("/api/")) {
      return rewrite(request, `/api${pathname}`, "api");
    }
  }

  const requestHeaders=new Headers(request.headers);
  requestHeaders.set("x-terraqo-pathname",pathname);
  return secure(NextResponse.next({request:{headers:requestHeaders}}), request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"]
};
