import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { waitForViewportPaint } from "./lib/viewport-paint";

async function main() {
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent("<h1>Synthetic viewport</h1>");
  await waitForViewportPaint(page);
  await page.evaluate(() => { window.requestAnimationFrame = () => 1; });
  const started = Date.now();
  await assert.rejects(waitForViewportPaint(page, 100), /VIEWPORT_PAINT_TIMEOUT/);
  assert.ok(Date.now() - started < 5_000);
  console.log("PASS: real Chromium paint and bounded stalled-frame rejection; no services or data accessed.");
} finally { await browser.close(); }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
