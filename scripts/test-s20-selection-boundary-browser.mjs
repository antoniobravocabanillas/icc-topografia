import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch();
try {
  for (const width of [1440, 375]) {
    for (const denied of [401, 403, 404, 410, 'network']) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      let outcome = 200;
      let calls = 0;
      await page.route('**/api/synthetic/access?access=check', async route => {
        calls++;
        if (outcome === 'network') return route.abort('failed');
        return route.fulfill({ status: outcome, json: outcome === 200
          ? { data: { fingerprint: 'allowed-v1' } } : { error: 'Unavailable' } });
      });
      await page.goto('http://localhost:3190/access-recovery');
      await expect(page.getByRole('heading', { name: 'Identidad privada sintética' })).toBeVisible();
      outcome = denied;
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.getByText('Identidad privada sintética')).toHaveCount(0);
      await expect(page.getByText('Material autorizado sintético')).toHaveCount(0);
      await expect(page.getByRole('status')).toContainText(denied === 401 ? 'Inicia sesión'
        : denied === 'network' ? 'No pudimos comprobar' : 'no está disponible');
      assert.ok(calls >= 2 && calls <= 4, 'Recovery must not cause a request loop');
      await page.close();
    }
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    await page.route('**/api/synthetic/access?access=check', route => route.fulfill({ json: { data: { fingerprint: 'allowed-v1' } } }));
    const expires = new Date(Date.now() + 4000).toISOString();
    await page.goto('http://localhost:3190/access-recovery?expires=' + encodeURIComponent(expires));
    await expect(page.getByRole('heading', { name: 'Identidad privada sintética' })).toBeVisible();
    await expect(page.getByText('Identidad privada sintética')).toHaveCount(0, { timeout: 7000 });
    await expect(page.getByRole('status')).toContainText('no está disponible');
    await page.close();
    console.log(`PASS ${width}: 401/403/404/410/network and local expiry remove authorized content. Access API mocked.`);
  }
} finally { await browser.close(); }
