import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, open, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

// Self-contained, local-only runner: node scripts/test-s20-discovery-empty-browser.mjs
// Optional port argument is restricted to 3191/3192. Never consumes project .env files.
// Add --keep-server after the port to transfer the owned server/temp cleanup to a parent.
const port = Number(process.argv[2] || 3191);
const keepServer = process.argv.includes('--keep-server');
assert.ok([3191, 3192].includes(port), 'Only isolated local fixture ports 3191/3192 are allowed');
const origin = `http://localhost:${port}`;
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = join(repo, 'scripts/fixtures/public-archive');
const temporary = await mkdtemp(join(tmpdir(), 's20-discovery-empty-'));
let server, browser, exited, logFile;
let completed = false;
const serverLog = () => readFile(join(temporary, 'server.log'), 'utf8').catch(() => 'No server log');

const need = {
  id: 'synthetic-need', lifecycle: 'ACTIVE', version: 1,
  currentRevision: {
    id: 'synthetic-need-revision', title: 'Control de campo S20', problem: 'Revisión de niveles',
    activities: ['Control de niveles'], context: 'Edificación', requiredTools: ['Nivel'],
    locationLabel: 'Lima', availableFrom: null, availableUntil: null,
    requirements: [{ label: 'Control de campo', priority: 'REQUIRED' }],
  },
};
const privateSentinel = 'PRIVATE_S20_MUST_NEVER_RENDER';
const match = {
  revisionId: 'synthetic-authorized-revision', worklogId: 'synthetic-worklog',
  needRevisionId: need.currentRevision.id, professionalProfileId: 'synthetic-profile',
  professionalName: 'Profesional sintético S20', professionalHref: `${origin}/cv/synthetic-s20`,
  evidenceHref: `${origin}/cv/synthetic-s20/evidencias/synthetic-worklog`,
  availability: 'AVAILABLE', title: 'Nivelación autorizada S20', summary: 'Fuente pública sintética autorizada.',
  occurredAt: '2026-11-20T15:00:00Z', locationLabel: 'Lima', accessKind: 'PUBLIC_CV',
  accessReferenceId: 'synthetic-public-reference', missingRequired: ['Confirmar alcance'],
  reasons: { required: [{ label: 'Control de campo', terms: ['niveles'] }], desirable: [], activityTerms: ['Nivelación'], toolTerms: ['Nivel'], locationTerms: ['Lima'] },
  // Deliberately overbroad synthetic response: the public UI must use only its projection.
  privateNotes: privateSentinel, privateSummary: privateSentinel, email: privateSentinel,
  phone: privateSentinel, user: { email: privateSentinel }, paymentDetails: privateSentinel,
};
const restricted = { activity: 'sin coincidencia', context: 'túnel', availability: 'WORKING', from: '2026-11-01', to: '2026-11-02' };

async function runCase(width, recovery) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const unexpected = [], errors = [], apiRequests = [], searches = [];
  let pending;
  page.on('pageerror', error => errors.push(error.message));
  await context.routeWebSocket('**/*', socket => {
    if (socket.url() === `ws://localhost:${port}/_next/webpack-hmr`) return socket.connectToServer();
    unexpected.push(`WebSocket ${socket.url()}`);
    socket.close();
  });
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) { unexpected.push(request.url()); return route.abort('blockedbyclient'); }
    if (url.pathname.startsWith('/api/')) {
      apiRequests.push(`${request.method()} ${url.pathname}`);
      if (request.method() === 'GET' && url.pathname === '/api/v1/work-needs') return route.fulfill({ json: { data: [need] } });
      if (request.method() === 'GET' && url.pathname === '/api/v1/evaluation-dossiers') return route.fulfill({ json: { data: [] } });
      if (request.method() === 'GET' && url.pathname === `/api/v1/work-needs/${need.id}/discover`) {
        searches.push(Object.fromEntries(url.searchParams));
        assert.equal(pending, undefined, 'No overlapping or automatic search');
        pending = route; // Released explicitly after loading-state assertions.
        return;
      }
      unexpected.push(`${request.method()} ${url.pathname}`);
      return route.abort('blockedbyclient');
    }
    if (request.method() === 'GET' && url.pathname.startsWith('/fonts/satoshi/')) {
      const name = url.pathname.split('/').pop();
      assert.ok(['satoshi-regular.woff2', 'satoshi-medium.woff2', 'satoshi-bold.woff2', 'satoshi-black.woff2'].includes(name));
      const bundled = name === 'satoshi-medium.woff2' ? 'satoshi-regular.woff2' : name === 'satoshi-black.woff2' ? 'satoshi-bold.woff2' : name;
      return route.fulfill({ contentType: 'font/woff2', body: await readFile(join(repo, 'public/fonts/satoshi', bundled)) });
    }
    if (request.method() === 'GET' && (url.pathname === '/discovery-recovery' || url.pathname.startsWith('/_next/static/'))) return route.continue();
    unexpected.push(`${request.method()} ${url.pathname}`);
    return route.abort('blockedbyclient');
  });
  try {
    await page.goto(`${origin}/discovery-recovery`);
    const panel = page.getByRole('region', { name: 'Explorar experiencia relacionada', exact: true });
    const initial = panel.getByRole('heading', { name: 'Explora a partir de tu necesidad', exact: true });
    const empty = panel.getByRole('heading', { name: 'Sin trabajos con estos criterios', exact: true });
    const loading = panel.getByRole('status').filter({ hasText: 'Comprobando trabajos y permisos vigentes…' });
    const apply = panel.getByRole('button', { name: 'Aplicar filtros', exact: true });
    const clear = panel.getByRole('button', { name: 'Quitar filtros', exact: true });
    const fields = {
      activity: panel.getByLabel('Actividad pertinente', { exact: true }),
      context: panel.getByLabel('Contexto del trabajo', { exact: true }),
      availability: panel.getByRole('combobox', { name: /^Disponibilidad declarada/ }),
      from: panel.getByLabel('Trabajo desde', { exact: true }),
      to: panel.getByLabel('Trabajo hasta', { exact: true }),
    };
    async function geometry() {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width}px: no horizontal overflow`);
      for (const control of [apply, ...Object.values(fields), ...(await clear.count() ? [clear] : [])]) {
        assert.equal(await control.evaluate(element => {
          const box = element.getBoundingClientRect();
          return box.height >= 44 && box.width >= 44 && box.left >= 0 && box.right <= innerWidth;
        }), true, 'Filter controls remain usable inside viewport');
      }
      await expect(page.locator('body')).not.toContainText(privateSentinel);
      assert.equal((await page.content()).includes(privateSentinel), false, 'Private response fields absent from DOM and attributes');
    }
    async function retained(values) {
      for (const [key, field] of Object.entries(fields)) await expect(field).toHaveValue(values[key]);
    }
    async function quiet() {
      const before = [...apiRequests];
      await page.waitForTimeout(600);
      assert.deepEqual(apiRequests, before, 'Settled state must not automatically search, retry, or refresh APIs');
    }
    async function start(button, expected) {
      const count = searches.length;
      await button.click();
      await expect.poll(() => searches.length).toBe(count + 1);
      assert.deepEqual(searches.at(-1), expected, 'Exact filters sent only after explicit action');
      await expect(loading).toBeVisible();
      await expect(panel).toHaveAttribute('aria-busy', 'true');
      await expect(initial).toHaveCount(0);
      await expect(empty).toHaveCount(0);
      await expect(panel.getByRole('alert')).toHaveCount(0);
      await expect(panel.locator('article')).toHaveCount(0);
      await expect(apply).toBeDisabled();
      await quiet();
    }
    async function respond(data, network = false) {
      const route = pending;
      assert.ok(route, 'Explicit search must be pending');
      pending = undefined;
      if (network) await route.abort('failed');
      else await route.fulfill({ json: { data } });
      await expect(panel).toHaveAttribute('aria-busy', 'false');
      await expect(loading).toHaveCount(0);
      await expect(apply).toBeEnabled();
    }
    async function authorized() {
      await expect(panel.getByRole('heading', { name: match.title, exact: true })).toBeVisible();
      await expect(panel.locator('article')).toHaveCount(1);
      await expect(panel).toContainText('Evidencia pública');
      await expect(panel).toContainText('1 trabajo relacionado');
      await expect(panel).toContainText('Confirmar alcance');
      await expect(panel.getByRole('link', { name: /Abrir fuente/ })).toHaveAttribute('href', match.evidenceHref);
      await expect(panel.getByRole('link', { name: /Profesional sintético S20/ })).toHaveAttribute('href', match.professionalHref);
      await expect(empty).toHaveCount(0);
      await expect(initial).toHaveCount(0);
      await expect(panel.getByRole('alert')).toHaveCount(0);
      await geometry();
      await quiet();
    }

    await expect(initial).toBeVisible();
    await expect(panel).toContainText('Inicia la búsqueda para revisar trabajos');
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    await expect(empty).toHaveCount(0);
    await expect(loading).toHaveCount(0);
    await quiet();
    assert.equal(searches.length, 0, 'Initial instruction does not auto-search');
    await geometry();
    for (const [key, value] of Object.entries(restricted)) {
      if (key === 'availability') await fields[key].selectOption(value);
      else await fields[key].fill(value);
    }
    await quiet();
    assert.equal(searches.length, 0, 'Changing filters alone does not search');
    await start(apply, restricted);
    await respond([]);
    await expect(empty).toBeVisible();
    await expect(panel).toContainText('No se han encontrado fuentes autorizadas con estos criterios.');
    await expect(initial).toHaveCount(0);
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await retained(restricted);
    await geometry();
    await quiet();

    const recovered = recovery === 'clear'
      ? { activity: '', context: '', availability: '', from: '', to: '' }
      : { ...restricted, activity: 'nivelación', context: 'edificación', availability: 'AVAILABLE', to: '2026-11-30' };
    if (recovery === 'change') {
      for (const [key, value] of Object.entries(recovered)) {
        if (key === 'availability') await fields[key].selectOption(value);
        else await fields[key].fill(value);
      }
      await quiet();
      assert.equal(searches.length, 1, 'Changing no-result criteria requires explicit submit');
    }
    const expectedQuery = Object.fromEntries(Object.entries(recovered).filter(([, value]) => value));
    await start(recovery === 'clear' ? clear : apply, expectedQuery);
    await respond([match]);
    await retained(recovered);
    await authorized();
    // Ensure a failed refresh retires an existing result and selection as well.
    await panel.getByRole('button', { name: `Seleccionar trabajo: ${match.title}`, exact: true }).click();
    await expect(panel.getByRole('complementary', { name: 'Selección para evaluación' })).toBeVisible();
    await start(apply, expectedQuery);
    await respond(undefined, true);
    await expect(panel.getByRole('alert')).toContainText('No se pudo actualizar la exploración');
    await expect(panel.getByRole('alert')).toContainText('Aplica los filtros para reintentar.');
    await expect(empty).toHaveCount(0);
    await expect(panel).not.toContainText('No se han encontrado fuentes autorizadas');
    await expect(panel.locator('article')).toHaveCount(0);
    await expect(panel.getByRole('complementary', { name: 'Selección para evaluación' })).toHaveCount(0);
    await retained(recovered);
    await geometry();
    await quiet();
    await start(apply, expectedQuery);
    await respond([match]);
    await retained(recovered);
    await authorized();
    await expect(panel.getByRole('button', { name: `Seleccionar trabajo: ${match.title}`, exact: true })).toHaveAttribute('aria-pressed', 'false');
    assert.equal(searches.length, 4, 'Exactly four explicitly initiated discovery GETs');
    assert.ok(apiRequests.every(request => request.startsWith('GET ')), 'No writes, analysis jobs, or private-source requests');
    assert.deepEqual(unexpected, [], 'No external or unmocked traffic');
    assert.deepEqual(errors, [], 'No browser runtime errors');
    console.log(`PASS ${width}px ${recovery}: initial ≠ loading ≠ empty ≠ network-error; retained filters; authorized recovery; 4 explicit GETs; no loops/private fields/overflow`);
  } finally {
    if (pending) await pending.abort().catch(() => {});
    await context.close();
  }
}

try {
  // Refuse occupied ports; never attach to or stop someone else's server.
  const probe = createServer();
  await new Promise((resolveProbe, reject) => {
    probe.once('error', reject);
    probe.listen(port, 'localhost', resolveProbe);
  });
  await new Promise((resolveProbe, reject) => probe.close(error => error ? reject(error) : resolveProbe()));
  await mkdir(join(temporary, 'app/discovery-recovery'), { recursive: true });
  await symlink(join(repo, 'node_modules'), join(temporary, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(temporary, 'app/discovery-recovery/page.tsx'), await readFile(join(fixture, 'app/discovery-recovery/page.tsx')));
  await writeFile(join(temporary, 'app/layout.tsx'), await readFile(join(fixture, 'app/layout.tsx')));
  const slash = value => value.replaceAll('\\', '/');
  // Standalone config overrides all four domains together. Shared canonical3190
  // config, fixture cache, tsconfig and generated next-env are never touched.
  await writeFile(join(temporary, 'next.config.mjs'), `export default ${JSON.stringify({
    env: Object.fromEntries(['SITE', 'PORTAL', 'ADMIN', 'API'].map(name => [`NEXT_PUBLIC_${name}_URL`, origin])),
    experimental: { externalDir: true }, devIndicators: false,
  })};\n`);
  const tsconfig = JSON.parse(await readFile(join(repo, 'tsconfig.json'), 'utf8'));
  tsconfig.compilerOptions.baseUrl = slash(repo);
  tsconfig.compilerOptions.paths = { '@/*': ['./*'] };
  tsconfig.include = ['next-env.d.ts', 'app/**/*.tsx', '.next/types/**/*.ts'];
  await writeFile(join(temporary, 'tsconfig.json'), JSON.stringify(tsconfig));
  await writeFile(join(temporary, 'package.json'), '{"private":true}');
  const tailwind = (await readFile(join(repo, 'tailwind.config.ts'), 'utf8'))
    .replaceAll('"./app/', `"${slash(repo)}/app/`)
    .replaceAll('"./components/', `"${slash(repo)}/components/`)
    .replaceAll('"./lib/', `"${slash(repo)}/lib/`);
  await writeFile(join(temporary, 'tailwind.config.ts'), tailwind);
  await writeFile(join(temporary, 'postcss.config.js'), 'module.exports = { plugins: { tailwindcss: {}, autoprefixer: {} } };');
  // Block server-side outbound sockets too, including Next child workers.
  await writeFile(join(temporary, 'local-network-only.cjs'), `
const net = require('node:net');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : typeof args[0] === 'object' ? args[0] : null;
  const host = options ? options.host : typeof args[1] === 'string' ? args[1] : 'localhost';
  if (!(options && options.path) && host && !['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error('S20 fixture blocked outbound socket');
  }
  return connect.apply(this, args);
};\n`);
  // Allowlist process settings rather than inheriting DB/provider credentials.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(path|systemroot|windir|temp|tmp|home|userprofile|appdata|localappdata|comspec|pathext)$/i.test(key)));
  Object.assign(env, { NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1', NODE_OPTIONS: `--require ${JSON.stringify(join(temporary, 'local-network-only.cjs'))}` });
  logFile = await open(join(temporary, 'server.log'), 'w');
  server = spawn(process.execPath, [join(repo, 'node_modules/next/dist/bin/next'), 'dev', temporary, '--hostname', 'localhost', '--port', String(port)], { cwd: temporary, env, stdio: ['ignore', logFile.fd, logFile.fd], windowsHide: true, detached: keepServer });
  exited = once(server, 'exit');
  const deadline = Date.now() + 120000;
  let ready = false;
  while (Date.now() < deadline) {
    assert.equal(server.exitCode, null, `Owned fixture exited: ${await serverLog()}`);
    try {
      const response = await fetch(`${origin}/discovery-recovery`, { signal: AbortSignal.timeout(2000), redirect: 'error' });
      if (response.ok) { ready = true; break; }
      if (response.status >= 500) throw new Error('FIXTURE_COMPILE_ERROR');
    } catch (error) {
      if (error.message === 'FIXTURE_COMPILE_ERROR') throw new Error(`Fixture compilation failed: ${await serverLog()}`);
      // Wait for this owned server only.
    }
    await delay(500);
  }
  assert.ok(ready, `Fixture did not become ready: ${await serverLog()}`);
  console.log(`READY owned fixture ${origin}; launcher PID ${server.pid}; temporary directory ${temporary}`);
  browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking'] });
  for (const width of [1440, 375]) for (const recovery of ['clear', 'change']) await runCase(width, recovery);
  completed = true;
} finally {
  await browser?.close();
  if (completed && keepServer) {
    server.unref();
    await logFile?.close();
    console.log(`KEPT owned fixture ${origin}; launcher PID ${server.pid}; directory ${temporary}; generated next-env: ${join(temporary, 'next-env.d.ts')}. Parent owns shutdown and temporary cleanup.`);
  } else {
    if (server && server.exitCode === null) {
      // Next owns a worker process. taskkill is limited to this exact spawned PID tree.
      if (process.platform === 'win32') {
        const stop = spawn('taskkill.exe', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        assert.equal((await once(stop, 'exit'))[0], 0, 'Owned fixture process tree stopped');
      } else server.kill('SIGTERM');
      await exited;
    }
    await logFile?.close();
    // Remove the junction itself before recursive temp cleanup; never traverse repo.
    await rm(join(temporary, 'node_modules'), { recursive: false, force: true });
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + (process.platform === 'win32' ? '\\' : '/')) && temporary.includes('s20-discovery-empty-'));
    await rm(temporary, { recursive: true, force: true });
    console.log(`CLEANUP owned fixture ${origin}, temporary cache/config/next-env removed; shared fixture untouched`);
  }
}
