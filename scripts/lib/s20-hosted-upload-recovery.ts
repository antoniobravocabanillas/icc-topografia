import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect as baseExpect, type BrowserContext } from "@playwright/test";

const expect = baseExpect.configure({ timeout: 45_000 });

/** Real authenticated staging UI, no API interception and no worklog submission. */
export async function verifyHostedRejectedUpload(context: BrowserContext, origin: string, artifactDir: string) {
  const page = await context.newPage();
  const writes: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/terraqo/worklog") && !["GET", "HEAD"].includes(request.method()))
      writes.push(request.method());
  });
  try {
    const response = await page.goto(origin + "/portal/bitacora", { waitUntil: "domcontentloaded", timeout: 45_000 });
    assert.equal(response?.status(), 200);
    const form = page.locator("#registrar-trabajo");
    await expect(form).toBeVisible();
    await page.setViewportSize({ width: 375, height: 900 });
    const title = form.locator('[name="title"]');
    await title.fill("Comprobación sintética de recuperación S20");
    const picker = form.locator('input[type="file"][multiple]');
    const bytes = await readFile(resolve("scripts/fixtures/public-archive/media/nivelacion.webp"));
    await picker.setInputFiles({ name: "nivelacion.webp", mimeType: "image/webp", buffer: bytes });
    await picker.setInputFiles({ name: "rechazado.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic") });
    const alert = form.getByRole("alert");
    await expect(alert).toContainText("selecciona una foto compatible");
    await expect(title).toHaveValue("Comprobación sintética de recuperación S20");
    await expect(picker).toHaveAttribute("aria-invalid", "true");
    const alertId = await alert.getAttribute("id");
    assert.ok(alertId);
    assert.ok((await picker.getAttribute("aria-describedby"))?.split(/\s+/).includes(alertId));
    const previews = form.locator('section[data-step="1"] img[alt^="Vista previa"]');
    await expect(previews).toHaveCount(1);
    assert.deepEqual(await previews.first().evaluate(async image =>
      Array.from(new Uint8Array(await (await fetch((image as HTMLImageElement).src)).arrayBuffer()))), [...bytes]);
    await alert.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(artifactDir, "s20-rejected-upload-375.png"), timeout: 45_000 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await picker.setInputFiles({ name: "corregida.webp", mimeType: "image/webp", buffer: bytes });
    await expect(alert).toHaveCount(0);
    await expect(previews).toHaveCount(2);
    assert.deepEqual(writes, [], "Rejection/correction must not submit or upload evidence");
    console.log(JSON.stringify({ gate: "s20-upload", passed: true, submitted: false }));
  } finally { await page.close(); }
}
