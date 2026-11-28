import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

// Uses the parent's isolated fixture. Every API request is intercepted; no DB,
// session provider, remote service or deployed application participates.
const origin = 'http://localhost:3190';
const identity = 'Identidad remota S20';
const photo = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="teal"/></svg>');
const row = {
  id: 'synthetic-collaboration', status: 'PROPOSAL_PENDING', version: 3,
  acceptedRevisionNo: null, conversationId: 'synthetic-conversation',
  workspace: { id: 'synthetic-workspace', name: 'Empresa remota S20' },
  professional: { id: 'synthetic-professional', name: identity, image: photo },
  proposals: [{
    id: 'synthetic-proposal', revisionNo: 3, status: 'PENDING',
    scope: 'Alcance remoto de prueba', roleTitle: 'Rol remoto S20',
    deliverables: ['Entregable remoto'], startsOn: null, endsOn: null,
    conditions: null, decisionComment: null,
    createdBy: { id: 'synthetic-author', name: 'Autor remoto S20' }, acceptances: [],
  }],
};
const draft = {
  'Alcance de esta versión': 'Inspección local sin enviar conservada',
  'Rol propuesto': 'Inspector local',
  'Entregables, uno por línea': 'Informe local\nPlanos locales',
  'Inicio, si corresponde': '2026-12-01',
  'Fin, si corresponde': '2026-12-04',
  'Condiciones pertinentes, sin datos de pago implícitos': 'Coordinar visita pendiente',
};

async function assertDraft(panel) {
  for (const [label, value] of Object.entries(draft)) {
    const field = label.endsWith('si corresponde')
      ? panel.getByLabel(label, { exact: true })
      : panel.getByRole('textbox', { name: label, exact: true });
    await expect(field).toHaveValue(value);
    await expect(field).toBeEditable();
  }
  await expect(panel.getByLabel('Profesional y conversación', { exact: true })).toHaveValue('synthetic-conversation');
  await expect(panel.getByLabel('Profesional y conversación', { exact: true })).toBeEnabled();
}

async function assertGeometry(page, panel) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await panel.locator('#collaboration-proposal-form').evaluate(form => {
    const bounds = form.getBoundingClientRect();
    return [...form.querySelectorAll('input, select, textarea')].every(field => {
      const box = field.getBoundingClientRect();
      return box.left >= bounds.left && box.right <= bounds.right;
    });
  }), true, 'Draft controls must fit inside the form');
}

const browser = await chromium.launch();
try {
  async function scenario(width, failure, action) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    const requests = [];
    const unexpected = [];
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    let readFailure = null;
    let writeFailure = action === 'refresh' ? null : failure;
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) {
        unexpected.push(request.url());
        return route.abort();
      }
      if (url.pathname.startsWith('/api/')) {
        const isRead = request.method() === 'GET' && url.pathname === '/api/v1/collaborations';
        const isWrite = request.method() === 'POST' && [
          '/api/v1/collaborations/synthetic-collaboration/proposals',
          '/api/v1/collaborations/synthetic-collaboration/cancel',
        ].includes(url.pathname);
        if (!isRead && !isWrite) {
          unexpected.push(`${request.method()} ${url.pathname}`);
          return route.abort();
        }
        requests.push({
          method: request.method(), path: url.pathname,
          key: request.headers()['idempotency-key'], body: request.postDataJSON(),
        });
        const status = isRead ? readFailure : writeFailure;
        if (status === 'network') return route.abort('failed');
        // Deliberately untrusted/error-body identity must not appear in recovery.
        if (status) return route.fulfill({ status, json: { error: { message: `Acceso denegado para ${identity}` } } });
        if (isRead) return route.fulfill({ json: { data: [row] } });
        if (action === 'refresh') readFailure = failure;
        return route.fulfill({ status: 201, json: { data: { id: row.id } } });
      }
      if (request.method() !== 'GET') {
        unexpected.push(`${request.method()} ${url.pathname}`);
        return route.abort();
      }
      if (url.pathname.startsWith('/fonts/satoshi/')) {
        const name = url.pathname.split('/').pop();
        assert.ok(['satoshi-regular.woff2', 'satoshi-bold.woff2'].includes(name));
        return route.fulfill({ contentType: 'font/woff2', body: await readFile(new URL(`../public/fonts/satoshi/${name}`, import.meta.url)) });
      }
      return route.continue();
    });
    try {
      await page.goto(`${origin}/recovery`);
      await page.evaluate(() => document.fonts.ready);
      const panel = page.getByTestId('collaboration-panel');
      await expect(panel).toHaveAttribute('aria-busy', 'false');
      await expect(panel.locator('article')).toContainText(identity);
      await expect(panel.locator('article img')).toHaveAttribute('src', photo);
      for (const [label, value] of Object.entries(draft)) await panel.getByLabel(label, { exact: true }).fill(value);
      const initialRequests = requests.length;
      assert.ok(initialRequests >= 1 && initialRequests <= 2, 'At most two initial reads (React strict effects)');
      assert.ok(requests.every(request => request.method === 'GET'));

      if (action === 'cancel') {
        await panel.getByText('Cancelar colaboración', { exact: true }).click();
        await panel.getByLabel('Motivo de cancelación', { exact: true }).fill('Motivo local que debe conservarse');
        await panel.getByRole('button', { name: 'Confirmar cancelación', exact: true }).click();
      } else {
        await panel.getByRole('button', { name: 'Enviar nueva versión', exact: true }).click();
      }
      const denied = failure === 401 || failure === 403;
      await expect(panel.getByRole('alert')).toBeVisible();
      await expect(panel).toHaveAttribute('aria-busy', 'false');
      await assertDraft(panel);
      await assertGeometry(page, panel);
      const afterFailure = initialRequests + (action === 'refresh' ? 2 : 1);
      assert.equal(requests.length, afterFailure);

      if (denied) {
        await expect(panel.getByRole('alert')).toContainText(failure === 401 ? 'Tu sesión' : 'Ya no tienes acceso');
        if (action !== 'refresh') await expect(panel.getByRole('alert')).toContainText('No se pudo confirmar el resultado');
        await expect(panel.locator('article')).toHaveCount(0);
        await expect(panel.locator('img')).toHaveCount(0);
        for (const value of [identity, 'Empresa remota S20', 'Autor remoto S20', 'Profesional de prueba', 'Conversación de prueba']) {
          assert.equal((await panel.innerHTML()).includes(value), false, `Expired identity must leave DOM: ${value}`);
        }
        await expect(panel).not.toContainText('Aún no hay propuestas');
        await expect(panel).not.toContainText('Enviar crea la versión 1');
        await expect(panel.getByRole('status')).toHaveCount(0);
        await expect(panel.getByRole('button', { name: 'Enviar propuesta', exact: true })).toBeDisabled();
        const checkAccess = panel.getByRole('button', { name: 'Comprobar acceso', exact: true });
        await expect(checkAccess).toBeEnabled();
        if (width === 375 && failure === 403 && action === 'proposal') {
          await mkdir('output/playwright/s20-recovery', { recursive: true });
          await page.screenshot({ path: 'output/playwright/s20-recovery/authorization-375.png', fullPage: true });
        }

        // Even a programmatic form submit cannot silently switch to create.
        await panel.locator('#collaboration-proposal-form').evaluate(form => form.requestSubmit());
        await page.waitForTimeout(250);
        assert.equal(requests.length, afterFailure, 'No automatic requests or unauthorized retry');

        readFailure = failure;
        await checkAccess.click();
        await expect(panel).toHaveAttribute('aria-busy', 'false');
        await expect(panel.getByRole('alert')).toContainText(failure === 401 ? 'Tu sesión' : 'Ya no tienes acceso');
        assert.equal(requests.length, afterFailure + 1, 'One read per explicit access check');
        await assertDraft(panel);

        readFailure = 'network';
        await checkAccess.click();
        await expect(panel.getByRole('alert')).toContainText('No hay conexión');
        await expect(panel.getByRole('button', { name: 'Enviar propuesta', exact: true })).toBeDisabled();
        await expect(panel.locator('article')).toHaveCount(0);
        await assertDraft(panel);

        readFailure = null;
        await checkAccess.click();
        await expect(panel.locator('article')).toContainText(identity);
        await expect(panel.getByRole('alert')).toHaveCount(0);
        await expect(checkAccess).toHaveCount(0);
        await assertDraft(panel);
        await expect(panel.getByRole('button', { name: 'Enviar nueva versión', exact: true })).toBeEnabled();
        assert.equal(requests.length, afterFailure + 3);

        if (action !== 'refresh') {
          writeFailure = null;
          if (action === 'cancel') {
            await panel.getByText('Cancelar colaboración', { exact: true }).click();
            await expect(panel.getByRole('textbox', { name: 'Motivo de cancelación', exact: true })).toHaveValue('Motivo local que debe conservarse');
            await panel.getByRole('button', { name: 'Reintentar cancelación', exact: true }).click();
          } else {
            await panel.getByRole('button', { name: 'Enviar nueva versión', exact: true }).click();
          }
          await expect(panel).toHaveAttribute('aria-busy', 'false');
          await expect(panel.getByRole('status')).toContainText(action === 'cancel' ? 'Colaboración cancelada' : 'Nueva versión enviada');
          const writes = requests.filter(request => request.method === 'POST');
          assert.equal(writes.length, 2);
          assert.match(writes[0].key, /^[a-f0-9-]{36}$/);
          assert.deepEqual(writes[1], writes[0], 'Same endpoint, payload and idempotency key after access recovery');
        }
      } else {
        await expect(panel.locator('article')).toContainText(identity);
        await expect(panel.locator('article img')).toHaveAttribute('src', photo);
        await expect(panel.getByRole('button', { name: 'Enviar nueva versión', exact: true })).toBeEnabled();
        await expect(panel.getByRole('button', { name: 'Comprobar acceso', exact: true })).toHaveCount(0);
      }
      const settledRequests = requests.length;
      await page.waitForTimeout(250);
      assert.equal(requests.length, settledRequests, 'No polling or retry storm');
      assert.deepEqual(unexpected, [], 'Only mocked API and local fixture assets allowed');
      assert.deepEqual(pageErrors, []);
      console.log(`PASS ${width} ${action} ${failure}: ${requests.length} bounded requests; ${denied ? 'identity removed, editable draft retained, explicit recovery' : 'transient failure retains remote rows and draft'}. API mocked.`);
    } finally {
      await context.close();
    }
  }

  for (const width of [1440, 375]) {
    for (const status of [401, 403]) {
      for (const action of ['proposal', 'cancel', 'refresh']) await scenario(width, status, action);
    }
  }
  for (const failure of ['network', 503]) {
    for (const action of ['proposal', 'refresh']) await scenario(375, failure, action);
  }
} finally {
  await browser.close();
}
