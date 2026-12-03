import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { BrowserContext, APIResponse } from "playwright";
import type { ReadAs, S24Selection } from "./s24-acceptance";

async function jsonData<T>(response: APIResponse): Promise<T> {
  return (await response.json()).data as T;
}

export async function verifyInvitedRevocation(input: {
  prisma: PrismaClient;
  origin: URL;
  selection: S24Selection;
  recipientEmail: string;
  evaluationDossierId: string;
  read: ReadAs;
  ownerContext: BrowserContext;
  reviewerContext: BrowserContext;
  duringGrant?: (grantId: string) => Promise<() => Promise<void>>;
}) {
  const {
    prisma,
    origin,
    selection,
    recipientEmail,
    read,
    ownerContext,
    reviewerContext,
    duringGrant,
  } = input;
  const { collection } = selection;
  const { version } = await prisma.terraqoShareCollection.findUniqueOrThrow({
    where: { id: collection.id },
    select: { version: true },
  });
  const headers = { Origin: origin.origin };
  const reviewsUrl = new URL("/api/v1/publication-reviews", origin).href;
  const ttl = new Date(Date.now() + 3600000).toISOString();
  const target = { email: recipientEmail, expiresAt: ttl, download: true, evaluationDossierId: input.evaluationDossierId };
  const reviewReq = await ownerContext.request.post(reviewsUrl, {
    headers,
    data: {
      collectionId: collection.id,
      expectedVersion: version,
      inviteTarget: target,
    },
  });
  assert.equal(reviewReq.status(), 200);
  const [review] =
    await jsonData<{ id: string; scopeHash: string }[]>(reviewReq);
  assert.ok(review);
  const approval = await reviewerContext.request.patch(reviewsUrl, {
    headers,
    data: {
      reviewId: review.id,
      payload: {
        decision: "APPROVED",
        confirmed: true,
        scopeHash: review.scopeHash,
      },
    },
  });
  assert.equal(approval.status(), 200);
  const grants = new URL(
    "/api/v1/share-collections/" + collection.id + "/grants",
    origin,
  ).href;
  const issued = await ownerContext.request.post(grants, {
    headers: { ...headers, "Idempotency-Key": randomUUID() },
    data: {
      inviteEmail: target.email,
      expiresAt: ttl,
      expectedVersion: version,
      scopes: ["VIEW_COLLECTION", "DOWNLOAD_MEDIA", "USE_IN_EVALUATION_DOSSIER"],
      evaluationDossierId: input.evaluationDossierId,
    },
  });
  assert.equal(issued.status(), 201);
  const {
    grant: { id: grantId },
  } = await jsonData<{ grant: { id: string } }>(issued);
  const shared = "/api/v1/shared-selections/" + collection.id;
  const transcript: { actor: string; resource: string; status: number }[] = [];
  const observe: ReadAs = async (actor, url) => {
    const response = await read(actor, url);
    transcript.push({
      actor,
      resource: createHash("sha256").update(url).digest("hex"),
      status: response.status,
    });
    return response;
  };
  assert.equal((await observe("reviewer", shared)).status, 200);
  assert.equal((await observe("stranger", shared)).status, 404);
  const urls = selection.records.map(({ selected, excluded }) => ({
    selected: shared + "/media/" + selected.id + "?download=1",
    excluded: shared + "/media/" + excluded.id + "?download=1",
  }));
  for (const [n, row] of urls.entries()) {
    const r = await observe("reviewer", row.selected);
    assert.equal(r.status, 200);
    assert.deepEqual(
      Buffer.from(await r.arrayBuffer()),
      selection.records[n].selected.bytes,
    );
    for (const actor of ["reviewer", "stranger"] as const)
      assert.equal((await observe(actor, row.excluded)).status, 404);
    assert.equal((await observe("stranger", row.selected)).status, 404);
  }
  let verifyDossier: (() => Promise<void>) | undefined;
  let dossierFailure: { error: unknown } | undefined;
  try { verifyDossier = await duringGrant?.(grantId); } catch (error) { dossierFailure = { error }; }
  {
    const access = await ownerContext.newPage();
    try {
      await access.goto(new URL("/portal/accesos", origin).href);
      const item = access.getByRole("article", {
        name: selection.collection.title,
        exact: true,
      });
      await item
        .getByRole("button", { name: "Revocar acceso", exact: true })
        .click();
      const decision = access.waitForResponse(
        (response) =>
          response.url() ===
            new URL(
              `/api/v1/share-collections/${selection.collection.id}/grants`,
              origin,
            ).href &&
          response.request().method() === "DELETE" &&
          response.request().postDataJSON()?.grantId === grantId,
      );
      await item
        .getByRole("button", { name: /^Confirmar revocaci.n$/ })
        .click();
      assert.equal((await decision).status(), 200);
    } finally {
      await access.close();
    }
  }
  const persisted = await prisma.terraqoAccessGrant.findUniqueOrThrow({
    where: { id: grantId },
  });
  assert.equal(persisted.lifecycle, "REVOKED");
  assert.ok(persisted.revokedAt);
  assert.equal(persisted.expiresAt.toISOString(), ttl);
  for (const actor of ["reviewer", "stranger"] as const) {
    for (const url of [
      shared,
      ...urls.flatMap((p) => [p.selected, p.excluded]),
    ]) {
      const r = await observe(actor, url);
      assert.equal(r.status, 404);
      assert.ok(!r.headers.get("content-type")?.includes("image/"));
    }
  }
  assert.ok(Date.now() < Date.parse(ttl));
  console.log('PASS S24 same grant and byte URLs denied after owner revocation before expiry.');
  if (dossierFailure) throw dossierFailure.error;
  await verifyDossier?.();
  assert.ok(Date.now() < Date.parse(ttl));
  return {
    reviewId: review.id,
    evidence: {
      observations: transcript,
      revokedAt: persisted.revokedAt,
      expiresAt: ttl,
      finishedAt: new Date().toISOString(),
    },
  };
}
