import type { Page } from "@playwright/test";

/** Background tabs may stop animation frames. Bound the wait so a visual probe
 * fails through fixture teardown instead of hanging until the build kills it. */
export async function waitForViewportPaint(page: Page, timeoutMs = 5_000) {
  await page.bringToFront();
  await page.evaluate(deadline => new Promise<void>((resolve, reject) => {
    let frame = 0;
    const timer = window.setTimeout(() => {
      cancelAnimationFrame(frame);
      reject(new Error("VIEWPORT_PAINT_TIMEOUT"));
    }, deadline);
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        window.clearTimeout(timer);
        resolve();
      });
    });
  }), timeoutMs);
}
