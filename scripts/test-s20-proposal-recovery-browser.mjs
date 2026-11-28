import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch();
await mkdir('output/playwright/s20-recovery', { recursive: true });
try {
  for (const width of [1440, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route('**/fonts/satoshi/*.woff2', async route => {
      const name = new URL(route.request().url()).pathname.split('/').pop();
      assert.ok(['satoshi-regular.woff2', 'satoshi-bold.woff2'].includes(name));
      await route.fulfill({ contentType: 'font/woff2', body: await readFile(new URL(`../public/fonts/satoshi/${name}`, import.meta.url)) });
    });
    const requests = [];
    // Model the server having accepted the operation while its response is lost.
    // This proves component retry behavior, not PostgreSQL durability/idempotency.
    const operations = new Map();
    await page.route('**/api/v1/collaborations**', async route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: { data: [] } });
      const key = request.headers()['idempotency-key'];
      const payload = request.postDataJSON();
      requests.push({ key, payload });
      operations.set(key, payload);
      if (requests.length === 1) return route.abort('failed');
      return route.fulfill({ status: 201, json: { data: { id: 'synthetic-collaboration' } } });
    });
    await page.goto('http://localhost:3190/recovery');
    await page.evaluate(() => document.fonts.ready);
    const panel = page.getByTestId('collaboration-panel');
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    await panel.getByLabel('Alcance de esta versión', { exact: true }).fill('Inspección de prueba conservada');
    await panel.getByLabel('Rol propuesto', { exact: true }).fill('Inspector de prueba');
    await panel.getByLabel('Entregables, uno por línea', { exact: true }).fill('Informe de prueba');
    const send = panel.getByRole('button', { name: 'Enviar propuesta', exact: true });
    await send.click();
    await expect(panel.getByRole('alert')).toContainText('No se pudo confirmar el envío');
    await expect(panel.getByRole('textbox', { name: 'Alcance de esta versión', exact: true })).toHaveValue('Inspección de prueba conservada');
    await expect(send).toBeEnabled();
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    await send.scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await panel.locator('form').evaluate(form => {
      const bounds = form.getBoundingClientRect();
      return [...form.querySelectorAll('input, select, textarea')].every(field => {
        const box = field.getBoundingClientRect();
        return box.left >= bounds.left && box.right <= bounds.right;
      });
    }), true, 'Inputs must fit the form even when global overflow is hidden');
    await page.screenshot({ path: `output/playwright/s20-recovery/proposal-${width}.png`, fullPage: true });
    await send.click();
    await expect(panel.getByRole('status')).toContainText('Propuesta enviada');
    assert.equal(requests.length, 2);
    assert.match(requests[0].key, /^[a-f0-9-]{36}$/);
    assert.deepEqual(requests[1], requests[0], 'Retry must preserve both operation key and payload');
    assert.equal(operations.size, 1);
    await page.close();
    console.log(`PASS ${width}: unconfirmed outcome, preserved form and exact retry. API mocked.`);
  }
} finally { await browser.close(); }
