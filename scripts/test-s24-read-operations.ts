import assert from "node:assert/strict";
import { matchS24Read, type S24ReadOperation } from "../lib/capability/s24-read-contract";

const cases: Array<{ pathname: string; operation: S24ReadOperation; params: Record<string, string>; module: string }> = [
  { pathname: "/api/v1/public/selections/public-slug_1", operation: "selection.public.read", params: { slug: "public-slug_1" }, module: "../app/api/v1/public/selections/[slug]/route.ts" },
  { pathname: "/api/v1/public/selections/public-slug_1/media/photo_1", operation: "selection.public.media", params: { slug: "public-slug_1", mediaId: "photo_1" }, module: "../app/api/v1/public/selections/[slug]/media/[mediaId]/route.ts" },
  { pathname: "/api/v1/shared-selections/selection_1", operation: "selection.shared.read", params: { id: "selection_1" }, module: "../app/api/v1/shared-selections/[id]/route.ts" },
  { pathname: "/api/v1/shared-selections/selection_1/media/photo_1", operation: "selection.shared.media", params: { id: "selection_1", mediaId: "photo_1" }, module: "../app/api/v1/shared-selections/[id]/media/[mediaId]/route.ts" },
  { pathname: "/api/v1/publication-reviews", operation: "publication-review.list", params: {}, module: "../app/api/v1/publication-reviews/route.ts" },
  { pathname: "/api/v1/publication-reviews/review_1/media/photo_1", operation: "publication-review.media", params: { reviewId: "review_1", mediaId: "photo_1" }, module: "../app/api/v1/publication-reviews/[reviewId]/media/[mediaId]/route.ts" },
];

async function main() {
  for (const item of cases) {
    assert.deepEqual(matchS24Read("GET", item.pathname), { operation: item.operation, params: item.params });
    for (const method of ["POST", "PATCH", "DELETE", "PUT", "HEAD", "OPTIONS", "get", "GET "]) {
      assert.equal(matchS24Read(method, item.pathname), null, `${method} must not dispatch ${item.operation}`);
    }
    for (const suffix of ["/", "/extra", "?download=1", "#fragment", "\n", "\r", "\0"]) {
      assert.equal(matchS24Read("GET", item.pathname + suffix), null, "Matcher accepts raw pathname only");
    }
  }
  for (const pathname of [
    "/api/v1/public/selections/", "/api/v1/public/selections/.", "/api/v1/public/selections/..",
    "/api/v1/public/selections/a/../b", "/api/v1/public/selections/a\\b", "/api/v1/public/selections/a%2fb",
    "/api/v1/public/selections/%41", "/api/v1/public/selections/%252f", "/api/v1/public/selections/%00",
    "/api/v1/public/selections/á", "/api/v1/public/selections/" + "a".repeat(81),
    "/api/v1/shared-selections//media/photo", "/api/v1/publication-reviews/review_1",
    "/api/v1/publication-reviews/review_1/media/" + "a".repeat(81),
    "/api/v1/prisma/user/findMany", "/api/v1/public/selections/__proto__/media/photo/extra",
    "//api/v1/publication-reviews", "https://example.test/api/v1/publication-reviews",
  ]) assert.equal(matchS24Read("GET", pathname), null, pathname);
  assert.ok(matchS24Read("GET", "/api/v1/shared-selections/" + "a".repeat(80)));

  // Query strings are not interpreted as operation/identity selectors. The
  // transport forwards the Request and the existing handler owns their meaning.
  for (const item of cases) {
    const url = new URL(`https://service.invalid${item.pathname}?download=1&access=check&userId=forged`);
    assert.deepEqual(matchS24Read("GET", url.pathname), { operation: item.operation, params: item.params });
  }
  console.log("PASS S24 read contract: six GET operations, exact params, ambiguous paths and all non-read methods denied.");
}
main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
