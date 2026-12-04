interface PlatformRequest {
  url?: URL | string;
  site?: { id?: string; url?: string };
}

export function matchesCapabilitySite(request: Request, origin: string, siteId: string) {
  const adapterUrl = new URL(request.url);
  const context = (globalThis as typeof globalThis & { Netlify?: { context?: PlatformRequest } }).Netlify?.context;
  if (!context) return adapterUrl.origin === origin;
  if (context.site?.id !== siteId) return false;
  if (context.url) {
    try { return new URL(context.url).origin === origin; } catch { return false; }
  }
  // Some Node adapters synthesize an internal HTTP URL. Require deployment
  // identity and the canonical authority when no ingress URL is supplied.
  try {
    return new URL(context.site.url ?? "").origin === origin &&
      (adapterUrl.hostname === new URL(origin).hostname || request.headers.get("host") === new URL(origin).host);
  } catch { return false; }
}
