import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { APIResponse, BrowserContext } from "playwright";
import { safeHostedFailure } from "./hosted-failure-diagnostic";
import {
  publicCaseRecordHref,
  publicWorkCaseHref,
  publicWorkCaseListHref,
} from "../../lib/terraqo/public-cv-permalink";
import { checkReviewSnapshot, type S24Selection } from "./s24-acceptance";

type Input = {
  db: PrismaClient;
  origin: URL;
  ownerContext: BrowserContext;
  reviewerContext: BrowserContext;
  anonymous: BrowserContext;
  selection: S24Selection;
  workspaceId: string;
  priorReviewId: string;
};

type CaseTarget = { id: string; version: number };
type Review = { id: string; scopeHash: string; collectionVersion: number };

// Only the guarded S24 runner supplies the fixture, database and signed-in sessions.
// The parent owns collection/review/blob cleanup. We own exactly one private group.
export async function checkHostedPublicWorkCase({
  db, origin, ownerContext, reviewerContext, anonymous, selection, workspaceId, priorReviewId,
}: Input) {
  const { collection, records } = selection;
  const group = {
    id: randomUUID(), professionalProfileId: collection.professionalProfileId,
    createdById: collection.createdById, workspaceId,
  };
  const groupTitle = `Agrupación privada de prueba ${group.id}`;
  const absolute = (path: string) => new URL(path, origin).href;
  const options = { headers: { Origin: origin.origin }, maxRedirects: 0, timeout: 30_000 };
  const reviewUrl = absolute("/api/v1/publication-reviews");
  const publishUrl = absolute(`/api/v1/share-collections/${collection.id}/projection`);
  const get = (path: string) => anonymous.request.get(absolute(path), { maxRedirects: 0, timeout: 30_000 });
  const current = () => db.terraqoShareCollection.findFirstOrThrow({
    where: { id: collection.id, createdById: group.createdById, professionalProfileId: group.professionalProfileId },
    select: { version: true, professionalProfile: { select: { username: true, liveCvEnabled: true } } },
  });

  let stage = "fixture preconditions";
  let checkpoint = "fixture-prior-review";
  let lastHttp: { status: number; expected: number; mediaStage?: string; trace?: string; netlifyRequest?: string } | undefined;
  async function http(label: string, request: () => Promise<APIResponse>, expected: number) {
    checkpoint = label;
    lastHttp = undefined;
    const response = await request();
    lastHttp = { status: response.status(), expected };
    if (response.status() !== expected) {
      const headers = response.headers();
      const stage = headers["x-terraqo-media-stage"];
      const trace = headers["x-terraqo-media-trace"];
      const requestId = headers["x-nf-request-id"];
      if (/^(pre-authorization|media-lookup|blob-read|post-authorization|response)$/.test(stage ?? "")) lastHttp.mediaStage = stage;
      if (/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(trace ?? "")) lastHttp.trace = trace;
      if (/^[A-Z0-9]{26}$/.test(requestId ?? "")) lastHttp.netlifyRequest = requestId;
    }
    assert.equal(response.status(), expected);
    return response;
  }

  async function requestReview(version: number, workCase?: CaseTarget) {
    const response = await http("review-request", () => ownerContext.request.post(reviewUrl, {
      ...options, data: { collectionId: collection.id, expectedVersion: version, workCase },
    }), 200);
    const rows: Review[] = (await response.json()).data;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].collectionVersion, version);
    assert.ok(rows[0].id && rows[0].scopeHash);
    return rows[0];
  }

  async function approve(review: Review) {
    await http("review-approve", () => reviewerContext.request.patch(reviewUrl, {
      ...options, data: { reviewId: review.id, payload: {
        decision: "APPROVED", confirmed: true, scopeHash: review.scopeHash,
      } },
    }), 200);
  }

  async function publish(version: number, workCase?: CaseTarget, expected = 200) {
    return http(workCase ? "publish-case" : "publish-ordinary", () => ownerContext.request.post(publishUrl, {
      ...options, data: { expectedVersion: version, workCase },
    }), expected);
  }

  async function revokeReview(review: Review) {
    await http("review-revoke", () => reviewerContext.request.delete(reviewUrl, {
      ...options, data: { reviewId: review.id, reason: "Retiro de la aceptación S24" },
    }), 200);
  }

  let attemptedCreate = false;
  try {
    const prior = await db.terraqoPublicationReview.findFirstOrThrow({
      where: { id: priorReviewId, collectionId: collection.id, workspaceId,
        requestedById: group.createdById, decision: "APPROVED", revokedAt: { not: null } },
      select: { collectionVersion: true },
    });
    checkpoint = "fixture-current-collection";
    const root = await current();
    const username = root.professionalProfile.username;
    assert.ok(username && root.professionalProfile.liveCvEnabled);
    assert.ok(root.version > prior.collectionVersion);
    assert.equal(records.length, 2);
    assert.equal(new Set(records.map(record => record.worklogId)).size, 2);
    checkpoint = "fixture-source-revisions";
    const sources = await db.terraqoWorklogRevision.findMany({
      where: { id: { in: records.map(record => record.revisionId) },
        worklog: { professionalProfileId: group.professionalProfileId, authorId: group.createdById,
          workspaceId, visibility: "PRIVATE", lifecycle: "PUBLISHED", deletedAt: null } },
      select: { id: true, worklogId: true, title: true, outcome: true, worklog: { select: { locationLabel: true } } },
    });
    assert.equal(sources.length, 2);
    // The previous S24 phase changed a live location after its original approval.
    // A fresh review must pin the current authorized value, never the old approval.
    const freshSelection: S24Selection = { collection, records: records.map(record => {
      const source = sources.find(row => row.id === record.revisionId && row.worklogId === record.worklogId);
      assert.ok(source);
      if (!record.fields.locationLabel) return record;
      assert.ok(source.worklog.locationLabel);
      return { ...record, fields: { ...record.fields, locationLabel: source.worklog.locationLabel } };
    }) };
    const forbidden = [groupTitle, ...records.map(record => record.excluded.id),
      ...sources.flatMap(source => [source.title, source.outcome]),
      sources.find(source => source.id === records[1].revisionId)?.worklog.locationLabel];
    assert.ok(forbidden.every(value => typeof value === "string" && value.length > 0));
    const checkPublicBody = (body: string) => {
      for (const value of forbidden) assert.ok(!body.includes(value!));
    };

    stage = "private group setup";
    checkpoint = "fixture-case-absence";
    assert.equal(await db.terraqoWorkCase.count({ where: { id: group.id } }), 0);
    attemptedCreate = true; // Includes a lost response after a successful nested create.
    checkpoint = "fixture-case-create";
    const target = await db.terraqoWorkCase.create({
      data: { ...group, title: groupTitle, lifecycle: "ACTIVE", records: { create: records.map(record => ({
        worklogId: record.worklogId, relationshipStatus: "CONFIRMED", confirmedAt: new Date(), confirmedById: group.createdById,
      })) } },
      select: { id: true, version: true },
    });

    stage = "ordinary publication with private overlap";
    const ordinary = await requestReview(root.version);
    await approve(ordinary);
    assert.equal((await publish(root.version, target, 409)).status(), 409);
    const normalResponse = await publish(root.version);
    assert.equal(normalResponse.status(), 200);
    const normalSlug: string = (await normalResponse.json()).data.slug;
    assert.ok(normalSlug);
    const selectionResponse = await http("ordinary-selection-read", () => get(`/api/v1/public/selections/${encodeURIComponent(normalSlug)}`), 200);
    assert.equal(selectionResponse.status(), 200);
    const normalItems = (await selectionResponse.json()).data.items;
    assert.deepEqual(normalItems.map((item: { worklogId: string }) => item.worklogId), records.map(record => record.worklogId));

    const cv = `/cv/${encodeURIComponent(username)}`;
    const list = publicWorkCaseListHref(username);
    const ordinaryCasePath = publicWorkCaseHref(username, normalSlug);
    for (const [index, path] of [cv, list].entries()) {
      const response = await http(`ordinary-public-route-${index}`, () => get(path), 200);
      assert.equal(response.status(), 200);
      const html = await response.text();
      checkPublicBody(html);
      assert.ok(!html.includes(ordinaryCasePath) && !html.includes(collection.title));
    }
    await http("ordinary-case-hidden", () => get(ordinaryCasePath), 404);
    await revokeReview(ordinary);

    stage = "explicit case proposal and fresh company approval";
    checkpoint = "case-current-collection";
    const next = await current();
    assert.ok(next.version > root.version);
    assert.equal((await publish(root.version, target, 409)).status(), 409);
    const review = await requestReview(next.version, target);
    assert.ok(review.id !== ordinary.id && review.scopeHash !== ordinary.scopeHash);
    assert.equal((await publish(next.version, target, 409)).status(), 409);
    const queue = await http("case-review-queue", () => reviewerContext.request.get(reviewUrl, options), 200);
    assert.equal(queue.status(), 200);
    const row = (await queue.json()).data.find((entry: Review) => entry.id === review.id);
    assert.ok(row && row.decision === "PENDING" && row.scopeHash === review.scopeHash);
    assert.match(row.snapshot.workCaseScope, /^[a-f0-9]{64}$/);
    checkReviewSnapshot(row.snapshot, freshSelection);
    await approve(review);
    const result = await publish(next.version, target);
    assert.equal(result.status(), 200);
    const slug: string = (await result.json()).data.slug;
    assert.ok(slug && slug !== normalSlug);
    const casePath = publicWorkCaseHref(username, slug);
    const access = `/api/public/cv/${encodeURIComponent(username)}/trabajos/${encodeURIComponent(slug)}`;
    const imagePath = (id: string) => `${access}/media/${encodeURIComponent(id)}`;
    const detailPaths = records.map(record => publicCaseRecordHref(username, slug, record.worklogId, record.revisionId));

    stage = "scoped routes and exact media";
    for (const [index, path] of [cv, list, casePath, ...detailPaths].entries()) {
      const response = await http(`scoped-public-route-${index}`, () => get(path), 200);
      assert.equal(response.status(), 200);
      checkPublicBody(await response.text());
    }
    for (const [index, { worklogId, selected, excluded }] of records.entries()) {
      const image = await http(`case-image-${index}`, () => get(imagePath(selected.id)), 200);
      assert.equal(image.status(), 200);
      assert.equal(image.headers()["content-type"], "image/webp");
      assert.match(image.headers()["cache-control"] ?? "", /no-store/);
      assert.ok(selected.bytes.equals(await image.body()));
      await http(`excluded-image-${index}`, () => get(imagePath(excluded.id)), 404);
      await http(`private-evidence-${index}`, () => get(`${cv}/evidencias/${encodeURIComponent(worklogId)}`), 404);
    }
    await http("cross-record-revision", () => get(publicCaseRecordHref(username, slug, records[0].worklogId, records[1].revisionId)), 404);

    stage = "anonymous CV, case, evidence and history";
    checkpoint = "browser-new-page";
    lastHttp = undefined;
    const page = await anonymous.newPage();
    page.setDefaultTimeout(30_000);
    page.setDefaultNavigationTimeout(30_000);
    try {
      checkpoint = "browser-cv";
      await page.goto(absolute(cv));
      await page.locator(`a[href="${casePath}"]`).waitFor();
      checkpoint = "browser-case-list";
      await page.getByRole("link", { name: "Ver todos los trabajos" }).click();
      await page.waitForURL(absolute(list));
      checkpoint = "browser-case";
      await page.locator(`a[href="${casePath}"]`).click();
      await page.waitForURL(absolute(casePath));
      const heading = page.getByRole("heading", { level: 1, name: collection.title, exact: true });
      await heading.waitFor();
      for (const [index, record] of freshSelection.records.entries()) {
        checkpoint = `browser-evidence-${index}`;
        const href = detailPaths[index];
        await page.locator(`a[href="${href}"]`).click();
        await page.waitForURL(absolute(href));
        await page.getByText(record.fields.summary, { exact: true }).waitFor();
        checkpoint = `browser-reload-${index}`;
        await page.reload();
        await page.getByText(record.fields.summary, { exact: true }).waitFor();
        if (record.fields.locationLabel) await page.getByText(record.fields.locationLabel, { exact: true }).waitFor();
        assert.deepEqual(await page.locator("article dl dt").allTextContents(),
          record.fields.locationLabel ? ["Ubicación", "Contribución"] : ["Contribución"]);
        checkpoint = `browser-image-${index}`;
        await page.waitForFunction(({ origin, path }) => Array.from(document.images).some(img => {
          const src = new URL(img.currentSrc || img.src, location.href);
          return src.origin === origin && src.pathname === path && img.complete && img.naturalWidth > 0;
        }), { origin: origin.origin, path: imagePath(record.selected.id) });
        checkPublicBody(await page.locator("body").innerText());
        checkpoint = `browser-history-${index}`;
        await page.goBack();
        await page.waitForURL(absolute(casePath));
        await heading.waitFor();
      }
      stage = "withdrawn case routes and media";
      await revokeReview(review);
      for (const [index, path] of [casePath, access, ...detailPaths, ...records.map(record => imagePath(record.selected.id))].entries()) {
        await http(`withdrawn-route-${index}`, () => get(path), 404);
      }
      const withdrawnCv = await http("withdrawn-cv", () => get(cv), 200);
      assert.equal(withdrawnCv.status(), 200);
      assert.ok(!(await withdrawnCv.text()).includes(casePath));
      checkpoint = "browser-withdrawn-list";
      lastHttp = undefined;
      await page.goto(absolute(list));
      await page.getByText("No hay trabajos agrupados disponibles.", { exact: true }).waitFor();
      assert.equal(await page.locator(`a[href="${casePath}"]`).count(), 0);
    } finally {
      await page.close();
    }
  } catch (error) {
    console.error(`S24_WORK_CASE_FAILURE ${JSON.stringify({ checkpoint, ...lastHttp, ...safeHostedFailure(error) })}`);
    // Browser/driver exceptions can embed headers, URLs, HTML or connection details.
    throw new Error(`Hosted WorkCase check failed during ${stage} (${checkpoint}).`);
  } finally {
    if (attemptedCreate) {
      try {
        await db.terraqoWorkCase.deleteMany({ where: group });
        assert.equal(await db.terraqoWorkCase.count({ where: { id: group.id } }), 0);
        assert.equal(await db.terraqoWorkCaseRecord.count({ where: { workCaseId: group.id } }), 0);
      } catch (error) {
        console.error(`S24_WORK_CASE_FAILURE ${JSON.stringify({ checkpoint: "fixture-case-cleanup", ...safeHostedFailure(error) })}`);
        throw new Error("Hosted WorkCase fixture cleanup failed.");
      }
    }
  }
  console.log("PASS S24 hosted WorkCase scope, navigation, withdrawal and exact group cleanup.");
}
