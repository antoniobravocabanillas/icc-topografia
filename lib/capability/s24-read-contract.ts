/** Business operations admitted by the S24 read boundary; never ORM operations. */
export type S24ReadOperation =
  | "selection.public.read"
  | "selection.public.media"
  | "selection.shared.read"
  | "selection.shared.media"
  | "publication-review.list"
  | "publication-review.media";

export type S24ReadMatch = {
  operation: S24ReadOperation;
  params: Record<string, string>;
};

// IDs and generated public slugs use this alphabet. Refuse percent escapes,
// dot segments, backslashes and extra segments instead of decoding twice across
// the proxy/router boundary. Query parameters remain in the original Request.
const segment = "([a-zA-Z0-9_-]{1,80})";
const routes: ReadonlyArray<{
  operation: S24ReadOperation;
  pathname: RegExp;
  keys: readonly string[];
}> = [
  { operation: "selection.public.read", pathname: new RegExp(`^/api/v1/public/selections/${segment}$`), keys: ["slug"] },
  { operation: "selection.public.media", pathname: new RegExp(`^/api/v1/public/selections/${segment}/media/${segment}$`), keys: ["slug", "mediaId"] },
  { operation: "selection.shared.read", pathname: new RegExp(`^/api/v1/shared-selections/${segment}$`), keys: ["id"] },
  { operation: "selection.shared.media", pathname: new RegExp(`^/api/v1/shared-selections/${segment}/media/${segment}$`), keys: ["id", "mediaId"] },
  { operation: "publication-review.list", pathname: /^\/api\/v1\/publication-reviews$/, keys: [] },
  { operation: "publication-review.media", pathname: new RegExp(`^/api/v1/publication-reviews/${segment}/media/${segment}$`), keys: ["reviewId", "mediaId"] },
];

export function matchS24Read(method: string, pathname: string): S24ReadMatch | null {
  if (method !== "GET") return null;
  // JavaScript's `$` also matches before a final newline. Explicitly constrain
  // the complete raw pathname before applying the anchored route patterns.
  if (!/^\/[a-zA-Z0-9_/-]+$/.test(pathname) || /[\r\n]/.test(pathname)) return null;
  for (const route of routes) {
    const match = route.pathname.exec(pathname);
    if (match) return {
      operation: route.operation,
      params: Object.fromEntries(route.keys.map((key, index) => [key, match[index + 1]])),
    };
  }
  return null;
}
