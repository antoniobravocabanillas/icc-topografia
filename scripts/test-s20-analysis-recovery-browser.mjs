import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

// Run against the sanitized isolated Next fixture on 3190. All APIs are mocked.
const origin = 'http://localhost:3190';
const source = { id: 'source-authorized', accessKind: 'PUBLIC_CV', worklogRevision: { id: 'revision-exact', title: 'Original autorizado', contentHash: 'synthetic-hash' } };
const dossier = {
  id: 'dossier-test', privateSummary: null, effectiveAnalysisStatus: 'NOT_REQUESTED', revokedSourceCount: 0,
  needRevision: { id: 'need-revision', title: 'Revisión topográfica', revisionNo: 1, requirements: [{ id: 'criterion', label: 'Control de campo', priority: 'REQUIRED' }] },
  professionalProfile: { id: 'profile-test', headline: null, user: { name: 'Profesional de prueba', image: null } },
  sources: [source], assessments: [], notes: [], questions: [],
};
const partial = 'RESULTADO PARCIAL NO AUTORIZADO';
const job = status => ({
  id: 'same-analysis', dossierId: dossier.id, purpose: 'EVIDENCE_SUMMARY', status,
  claims: [{ text: partial, kind: 'EXPLICIT_DATA', citations: [] }], missing: [partial],
  attemptCount: 1, maxAttempts: 3, failureCode: null, cancellable: false, retryable: false,
  usage: { inputTokens: null, outputTokens: null, estimatedCostMicros: null, latencyMs: null },
});
const browser = await chromium.launch();
try {
  for (const width of [1440, 375]) for (const failure of ['network', '503', 'timeout', 'limit', 'start-network', 'start-503']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    const requests = [], unexpected = [], errors = [], creations = [];
    let phase = failure, getCount = 0, sourceReads = 0;
    page.on('pageerror', error => errors.push(error.message));
    // Accelerate only the component's exact polling delay/deadline, leaving UI
    // frames and source authorization refresh untouched. No product test hooks.
    await page.addInitScript(() => {
      const native = window.setTimeout.bind(window);
      window.setTimeout = (callback, delay, ...args) => native(callback, delay === 2000 ? 10 : delay === 15000 ? 100 : delay, ...args);
    });
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) { unexpected.push(request.url()); return route.abort(); }
      if (url.pathname.startsWith('/api/')) {
        requests.push(`${request.method()} ${url.pathname}`);
        if (request.method() === 'GET' && url.pathname === '/api/v1/work-needs') return route.fulfill({ json: { data: [] } });
        if (request.method() === 'GET' && url.pathname === '/api/v1/evaluation-dossiers') return route.fulfill({ json: { data: [dossier] } });
        if (request.method() === 'POST' && url.pathname === '/api/v1/analysis-jobs') {
          assert.deepEqual(request.postDataJSON().sourceRevisionIds, ['revision-exact']);
          assert.ok(request.headers()['idempotency-key']);
          creations.push({ body: request.postData(), key: request.headers()['idempotency-key'] });
          if (phase === 'start-network') return route.abort('failed');
          if (phase === 'start-503') return route.fulfill({ status: 503, json: { error: { message: 'Análisis no disponible. Continúa con la evaluación manual.' }, data: job('READY') } });
          return route.fulfill({ json: { data: job('QUEUED') } });
        }
        if (request.method() === 'GET' && url.pathname === '/api/v1/analysis-jobs/same-analysis') {
          getCount++;
          if (phase === 'network') return route.abort('failed');
          if (phase === '503') return route.fulfill({ status: 503, json: { error: { message: partial }, data: job('READY') } });
          if (phase === 'timeout') { await new Promise(resolve => setTimeout(resolve, 250)); return route.abort(); }
          return route.fulfill({ json: { data: job(phase === 'limit' ? 'PROCESSING' : 'FAILED') } });
        }
        if (request.method() === 'GET' && url.pathname === '/api/v1/evaluation-dossiers/dossier-test/sources/source-authorized') {
          sourceReads++;
          return route.fulfill({ json: { data: { sourceId: source.id, revisionId: 'revision-exact', fields: { title: source.worklogRevision.title, summary: 'Contenido original autorizado', privateNotes: partial } } } });
        }
        unexpected.push(`${request.method()} ${url.pathname}`); return route.abort();
      }
      if (request.method() !== 'GET') { unexpected.push(request.method()); return route.abort(); }
      if (url.pathname.startsWith('/fonts/satoshi/')) {
        const name = url.pathname.split('/').pop();
        assert.ok(['satoshi-regular.woff2', 'satoshi-medium.woff2', 'satoshi-bold.woff2', 'satoshi-black.woff2'].includes(name));
        const bundled = name === 'satoshi-medium.woff2' ? 'satoshi-regular.woff2' : name === 'satoshi-black.woff2' ? 'satoshi-bold.woff2' : name;
        return route.fulfill({ contentType: 'font/woff2', body: await readFile(new URL(`../public/fonts/satoshi/${bundled}`, import.meta.url)) });
      }
      return route.continue();
    });
    try {
      await page.goto(`${origin}/analysis-recovery`);
      const panel = page.getByRole('region', { name: 'Evaluación privada', exact: true });
      await expect(panel).toBeVisible();
      const note = panel.getByRole('textbox', { name: 'Observación del equipo', exact: true });
      const rationale = panel.getByRole('textbox', { name: 'Conclusión y sustento', exact: true });
      const criterion = panel.getByRole('combobox', { name: 'Estado de Control de campo', exact: true });
      const checkbox = panel.getByRole('checkbox', { name: 'Original autorizado', exact: true });
      await note.fill('Nota manual conservada');
      await rationale.fill('Sustento manual conservado');
      await criterion.selectOption('DECLARED');
      await checkbox.check();
      async function retained() {
        await expect(note).toHaveValue('Nota manual conservada');
        await expect(rationale).toHaveValue('Sustento manual conservado');
        await expect(criterion).toHaveValue('DECLARED');
        await expect(checkbox).toBeChecked();
        await expect(note).toBeEditable();
        await expect(panel).not.toContainText(partial);
      }
      async function original() {
        const before = sourceReads;
        await panel.getByRole('button', { name: /Original autorizado.*Abrir fuente y versión/ }).click();
        const viewer = panel.getByRole('region', { name: 'Detalle de fuente y versión' });
        await expect(viewer).toContainText('Versión exacta: revision-exact');
        await expect(viewer).toContainText('Contenido original autorizado');
        await expect(viewer).not.toContainText(partial);
        assert.ok(sourceReads - before >= 1 && sourceReads - before <= 2, 'One authorized read per mount (two with React strict effects)');
        await panel.getByRole('button', { name: 'Cerrar fuente', exact: true }).click();
      }
      await original();
      await panel.getByRole('button', { name: 'Analizar fuentes', exact: true }).click();
      if (failure.startsWith('start-')) {
        const alert = page.locator('main').getByRole('alert');
        await expect(alert).toBeVisible();
        await expect(alert).toContainText('evaluación manual');
        await expect(panel.getByRole('button', { name: 'Analizar fuentes', exact: true })).toBeEnabled();
        await retained();
        await original();
        await page.waitForTimeout(300);
        assert.equal(getCount, 0, 'A rejected creation must not start polling');
        assert.equal(requests.filter(value => value.startsWith('POST ')).length, 1, 'No automatic creation retry');
        phase = 'recovered';
        await panel.getByRole('button', { name: 'Analizar fuentes', exact: true }).evaluate(button => { button.click(); button.click(); });
        await expect(panel.getByRole('alert')).toContainText('El análisis no pudo completarse');
        assert.equal(creations.length, 2, 'Double activation creates only one retry request');
        assert.deepEqual(creations[1], creations[0], 'Retry preserves exact body and operation key after ambiguous creation failure');
        assert.equal(getCount, 1);
        await retained();
        await original();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.deepEqual(unexpected, []);
        assert.deepEqual(errors, []);
        console.log(`PASS ${width}px ${failure}: retained manual fields and source, exact-key explicit retry, duplicate activation blocked`);
        continue;
      }
      const resume = panel.getByRole('button', { name: 'Reanudar consulta', exact: true });
      await expect(resume).toBeVisible({ timeout: 20000 });
      await expect(panel.getByRole('alert')).toContainText(failure === 'limit' ? 'límite de consultas' : 'No se pudo comprobar');
      assert.equal(getCount, failure === 'limit' ? 90 : 1);
      await retained();
      await original();
      const pausedReads = getCount;
      await page.waitForTimeout(300);
      assert.equal(getCount, pausedReads, 'No automatic loop after pause');
      await expect(panel.getByRole('button', { name: 'Analizar fuentes', exact: true })).toBeDisabled();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await resume.evaluate(button => { const r = button.getBoundingClientRect(); return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth; }), true);
      if (failure === 'network') {
        await panel.locator('section[aria-labelledby="analysis-heading"]').screenshot({ path: join(tmpdir(), `s20-analysis-recovery-${width}.png`) });
      }
      phase = '503';
      await resume.click();
      await expect(resume).toBeVisible();
      await expect.poll(() => getCount).toBe(pausedReads + 1);
      await page.waitForTimeout(300);
      assert.equal(getCount, pausedReads + 1, 'Failed explicit recovery stays bounded');
      await retained();
      phase = 'recovered';
      // Same-tick duplicate activation must produce one GET and zero POSTs.
      await resume.evaluate(button => { button.click(); button.click(); });
      await expect(panel.getByRole('alert')).toContainText('El análisis no pudo completarse');
      await expect(resume).toHaveCount(0);
      assert.equal(getCount, pausedReads + 2);
      await original();
      await retained();
      const settled = requests.length;
      await page.waitForTimeout(300);
      assert.equal(requests.length, settled);
      assert.equal(requests.filter(value => value.startsWith('POST ')).length, 1, 'Exactly one job creation; recovery is GET only');
      assert.ok(sourceReads >= 3 && sourceReads <= 6, 'Exact authorized original reopened after polling failure and terminal failure');
      assert.deepEqual(unexpected, []);
      assert.deepEqual(errors, []);
      console.log(`PASS ${width}px ${failure}: ${getCount} bounded status GETs, one POST, originals and manual fields retained`);
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
