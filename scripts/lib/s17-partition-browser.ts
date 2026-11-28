import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect as baseExpect, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import type { S17PartitionFixture } from "./s17-partition-fixture";
const expect = baseExpect.configure({ timeout: 45_000 });
export type PartitionSessions = Record<"company" | "professional" | "other" | "anonymous", BrowserContext>;

/** Independent follow-up; the original full journey and its cancellation checks remain unchanged. */
export async function verifyPartitionCancellation(db: PrismaClient, f: S17PartitionFixture,
  s: PartitionSessions, pages: [Page, Page], origin: string, artifactDir: string) {
  const id = f.collaboration.id, path = `/api/v1/collaborations/${id}/cancel`;
  const history = await db.terraqoCollaborationProposal.findMany({ where: { collaborationId: id }, include: { acceptances: true } });
  const company = pages[0], panel = company.getByTestId("collaboration-panel");
  const visit = async (page: Page, workspace: boolean) => {
    const r = await page.goto(`${origin}/${workspace ? "admin" : "portal"}/mensajes?conversation=${f.collaboration.conversationId}`, { waitUntil: "domcontentloaded" });
    assert.equal(r?.status(), 200);
    await expect(page.getByTestId("collaboration-panel")).toHaveAttribute("aria-busy", "false");
  };
  await visit(company, true);
  const card = panel.getByRole("article").filter({ has: company.getByRole("heading", { name: "Seguimiento S17", exact: true }) });
  await card.getByText("Cancelar colaboración", { exact: true }).click();
  const reason = "Cancelación sintética motivada " + f.run;
  await card.getByLabel("Motivo de cancelación", { exact: true }).fill(reason);
  const [response] = await Promise.all([
    company.waitForResponse(r => r.url() === origin + path && r.request().method() === "POST"),
    card.getByRole("button", { name: "Confirmar cancelación", exact: true }).click(),
  ]);
  assert.equal(response.status(), 200);
  const data = (await response.json()).data, payload = response.request().postDataJSON();
  const key = response.request().headers()["idempotency-key"];
  assert.ok(key); assert.equal(payload.expectedVersion, f.collaboration.version);
  const saved = await db.terraqoCollaboration.findUniqueOrThrow({ where: { id } });
  const events = () => db.activityLog.findMany({ where: { entityId: id, id: { startsWith: "collaboration-cancel:v1:" } } });
  const beforeEvents = await events();
  assert.equal(beforeEvents.length, 1); assert.equal(saved.status, "CANCELLED");
  assert.equal(saved.version, f.collaboration.version + 1);
  await db.user.update({ where: { id: f.owner }, data: { name: "Nombre posterior S17" } });
  const send = (ctx: BrowserContext, body: object, operationKey: string) => ctx.request.post(origin + path,
    { headers: { Origin: origin, "Idempotency-Key": operationKey }, data: body, timeout: 45_000, maxRedirects: 0 });
  const replay = await send(s.company, payload, key);
  assert.equal(replay.status(), 200); assert.deepEqual((await replay.json()).data, data);
  assert.equal((await send(s.company, { ...payload, reason: "Conflicto sintético" }, key)).status(), 409);
  assert.equal((await send(s.anonymous, payload, randomUUID())).status(), 401);
  assert.equal((await send(s.other, payload, randomUUID())).status(), 403);
  assert.deepEqual(await db.terraqoCollaboration.findUniqueOrThrow({ where: { id } }), saved);
  assert.deepEqual(await events(), beforeEvents);
  assert.deepEqual(await db.terraqoCollaborationProposal.findMany({ where: { collaborationId: id }, include: { acceptances: true } }), history);
  for (const [i, workspace] of [[0, true], [1, false]] as const) {
    const r = await s[workspace ? "company" : "professional"].request.get(origin + `/api/v1/collaborations?collaborationId=${id}${workspace ? "&view=workspace" : ""}`);
    assert.equal(r.status(), 200);
    const rows = (await r.json()).data;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "CANCELLED"); assert.equal(rows[0].cancellationReason, reason);
    assert.equal(rows[0].cancelledAt, saved.cancelledAt?.toISOString());
    assert.deepEqual(rows[0].cancellationActor, { id: f.owner, name: "Responsable S17" });
    await visit(pages[i], workspace);
    await expect(pages[i].getByTestId("collaboration-panel").getByText(reason, { exact: true })).toBeVisible();
    await expect(pages[i].getByText("Responsable: Responsable S17", { exact: true })).toBeVisible();
    await pages[i].screenshot({ path: resolve(artifactDir, `cancellation-${i}.png`) });
  }
}
