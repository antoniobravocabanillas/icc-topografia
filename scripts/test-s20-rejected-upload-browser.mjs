import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

// Requires the existing sanitized public-archive fixture; never starts a server.
// Run: node scripts/test-s20-rejected-upload-browser.mjs
const origin = 'http://localhost:3193';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const photo = name => ({ name, mimeType: 'image/png', buffer: png });
const scenarios = [
  {
    name: 'type',
    rejected: () => [{ name: 'evidencia-rechazada.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic rejected evidence') }],
    error: 'selecciona una foto compatible',
  },
  {
    name: 'size',
    rejected: () => [{ name: 'foto-grande.png', mimeType: 'image/png', buffer: Buffer.alloc(8 * 1024 * 1024 + 1) }],
    error: 'supera el máximo de 8 MB',
  },
  {
    name: 'cardinality',
    // One accepted photo plus six new photos exceeds the combined limit.
    rejected: () => Array.from({ length: 6 }, (_, i) => photo(`exceso-${i}.png`)),
    error: 'Puedes adjuntar hasta 6 evidencias',
  },
];

const browser = await chromium.launch();
try {
  for (const width of [1280, 375]) for (const scenario of scenarios) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    try {
      const unexpected = [], apiRequests = [], errors = [];
      // No provider, database, geolocation or external network access is needed.
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== origin) {
          unexpected.push(`${request.method()} ${url.origin}${url.pathname}`);
          return route.abort('blockedbyclient');
        }
        if (url.pathname.startsWith('/fonts/satoshi/')) {
          const name=url.pathname.split('/').pop();
          assert.ok(['satoshi-regular.woff2','satoshi-medium.woff2','satoshi-bold.woff2','satoshi-black.woff2'].includes(name));
          const file=name==='satoshi-medium.woff2'?'satoshi-regular.woff2':name==='satoshi-black.woff2'?'satoshi-bold.woff2':name;
          return route.fulfill({contentType:'font/woff2',body:await readFile(new URL(`../public/fonts/satoshi/${file}`,import.meta.url))});
        }
        if (url.pathname.startsWith('/api/')) {
          apiRequests.push(`${request.method()} ${url.pathname}`);
          if (request.method() === 'GET' && url.pathname === '/api/terraqo/worklog/draft') {
            return route.fulfill({ json: { draft: null, revision: null } });
          }
          unexpected.push(`${request.method()} ${url.pathname}`);
          return route.fulfill({ status: 503, json: { error: 'Unexpected synthetic API request' } });
        }
        if (request.method() !== 'GET' || (url.pathname !== '/captura' && !url.pathname.startsWith('/_next/'))) {
          unexpected.push(`${request.method()} ${url.pathname}`);
          return route.abort('blockedbyclient');
        }
        return route.continue();
      });
      // HMR is unnecessary; block all sockets so none can bypass HTTP routing.
      await context.routeWebSocket('**/*', socket => socket.close());
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${origin}/captura`);
      await expect(page.getByRole('heading', { name: 'Registrar trabajo', exact: true })).toBeVisible();
      const form = page.locator('form').filter({ has: page.locator('input[name="title"]') });
      const files = form.locator('input[type="file"][multiple]');
      const camera = form.locator('input[type="file"][capture]');
      const title = form.locator('input[name="title"]');
      const summary = form.locator('textarea[name="summary"]');
      const links = form.locator('textarea[name="evidenceUrls"]');
      const titleText = 'Control topográfico sintético';
      let summaryText = 'Registro sintético con evidencia válida que debe conservarse al rechazar una selección.';
      const linkText = 'https://evidence.invalid/synthetic-reference';
      await title.fill(titleText);
      await summary.fill(summaryText);
      await links.fill(linkText);
      await files.setInputFiles(photo('foto-valida.png'));
      const previews = form.locator('section[data-step="1"] img[alt^="Vista previa"]');
      await expect(previews).toHaveCount(1);
      const originalSrc = await previews.first().getAttribute('src');
      const retained = async (count = 1) => {
        await expect(title).toHaveValue(titleText);
        await expect(summary).toHaveValue(summaryText);
        await expect(links).toHaveValue(linkText);
        await expect(previews).toHaveCount(count);
        assert.deepEqual(await previews.first().evaluate(async image =>
          Array.from(new Uint8Array(await (await fetch(image.src)).arrayBuffer()))), [...png],
        'The original accepted file bytes must survive rejection and correction');
      };
      await files.setInputFiles(scenario.rejected());
      const error = form.getByRole('alert');
      await expect(error).toBeVisible();
      await expect(error).toContainText(scenario.error);
      await expect(error).toContainText('El texto y las evidencias ya añadidas se conservan.');
      await expect(files).toHaveAttribute('aria-invalid', 'true');
      await expect(camera).toHaveAttribute('aria-invalid', 'true');
      const errorId = await error.getAttribute('id');
      for (const input of [files, camera]) {
        const describedBy = (await input.getAttribute('aria-describedby')).split(/\s+/);
        assert.ok(describedBy.includes(errorId), 'Both upload controls must reference the persistent inline error');
        assert.ok(describedBy.length === 2, 'Keep format and size guidance associated with the controls');
        for (const id of describedBy) assert.equal(await page.evaluate(value => Boolean(document.getElementById(value)), id), true);
      }
      // Rejection must not be reported only in the global submission status.
      await expect(form.getByRole('status').filter({ hasText: scenario.error })).toHaveCount(0);
      await retained();
      await expect(previews.first()).toHaveAttribute('src', originalSrc);
      assert.equal(await files.evaluate(input => input.files.length), 0, 'Reset the picker so the same rejected file can be selected again');
      // Cancelling and unrelated edits do not resolve a rejected selection.
      await files.setInputFiles([]);
      summaryText += ' Texto adicional conservado.';
      await summary.fill(summaryText);
      await expect(error).toBeVisible();
      await files.setInputFiles(scenario.rejected());
      await expect(error).toContainText(scenario.error);
      await retained();
      await form.getByRole('button', { name: 'Continuar', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Revisa tu registro', exact: true })).toBeVisible();
      await form.getByRole('button', { name: 'Volver', exact: true }).click();
      await expect(error).toBeVisible();
      await retained();
      await error.scrollIntoViewIfNeeded();
      assert.equal(await error.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth && element.scrollWidth <= element.clientWidth;
      }), true, 'The error must wrap within the viewport');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if(scenario.name==='type') await form.locator('section[data-step="1"]').screenshot({path:join(tmpdir(),`s20-rejected-upload-${width}.png`)});
      // A corrected selection through either upload control resolves only this error.
      await (scenario.name === 'size' ? camera : files).setInputFiles(photo('foto-corregida.png'));
      await expect(error).toHaveCount(0);
      for (const input of [files, camera]) {
        await expect(input).not.toHaveAttribute('aria-invalid', 'true');
        assert.equal((await input.getAttribute('aria-describedby')).split(/\s+/).length, 1);
      }
      await retained(2);
      assert.ok(apiRequests.every(request => request === 'GET /api/terraqo/worklog/draft'), 'Selection and correction must not upload or publish');
      assert.deepEqual(unexpected, []);
      assert.deepEqual(errors, []);
      console.log(`PASS ${width}px ${scenario.name}: persistent accessible inline error, valid file/text retained, corrected selection accepted; APIs mocked`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
