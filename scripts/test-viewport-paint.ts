import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { waitForViewportPaint, waitForDocumentFonts } from "./lib/viewport-paint";

async function main() {
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent("<h1>Synthetic viewport</h1>");
  await waitForViewportPaint(page);
  await waitForDocumentFonts(page);
  await page.evaluate('Object.defineProperty(document.fonts, "ready", { configurable: true, get: () => new Promise(() => {}) })');
  const fontsStarted = Date.now();
  await assert.rejects(waitForDocumentFonts(page, 100), /DOCUMENT_FONTS_TIMEOUT/);
  assert.ok(Date.now() - fontsStarted < 5_000);
  await page.evaluate(() => { Reflect.deleteProperty(document.fonts, "ready"); });
  await waitForDocumentFonts(page);
  await page.evaluate(() => { window.requestAnimationFrame = () => 1; });
  const started = Date.now();
  await assert.rejects(waitForViewportPaint(page, 100), /VIEWPORT_PAINT_TIMEOUT/);
  assert.ok(Date.now() - started < 5_000);
  console.log("PASS: real Chromium fonts/paint, bounded stalled-font/frame rejection and font recovery; no services or data accessed.");
} finally { await browser.close(); }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
