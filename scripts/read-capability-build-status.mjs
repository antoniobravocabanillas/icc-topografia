import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Read-only operator utility. Never emit authentication, raw logs or environment.
const [deployId, ...extra] = process.argv.slice(2);
assert.match(deployId || '', /^[a-f0-9]{24}$/); assert.equal(extra.length, 0);
const siteId = '3f04600d-561a-4843-a662-82cb417d1170';
const r = createRequire(new URL('../node_modules/netlify-cli/package.json', import.meta.url));
const { getAPIToken } = await import(pathToFileURL(r.resolve('@netlify/dev-utils')).href);
const { NetlifyAPI } = await import(pathToFileURL(r.resolve('@netlify/api')).href);
const token = await getAPIToken();
const api = new NetlifyAPI(token);
const deploy = await api.getSiteDeploy({ site_id: siteId, deploy_id: deployId });
assert.equal(deploy.site_id, siteId); assert.equal(deploy.branch, 'codex/isolated-capability-4676a5d');
console.log(JSON.stringify({ deployId, state: deploy.state, commit: deploy.commit_ref,
  buildId: deploy.build_id, published: deploy.published_at, failed: Boolean(deploy.error_message) }));
const runs = await api.getLatestPluginRuns({ site_id: siteId, packages: ['/plugins/terraqo-staging-gate'] });
console.log(JSON.stringify({ gatePlugin: runs.map(run => ({ deployId: run.deploy_id,
  current: run.deploy_id === deployId, state: run.state })) }));
const WS = r('ws');
const events = new Set();
await new Promise(resolve => {
  const ws = new WS('wss://socketeer.services.netlify.com/build/logs');
  const timer = setTimeout(() => { ws.close(); resolve(); }, 8000);
  ws.on('open', () => ws.send(JSON.stringify({ deploy_id: deployId, site_id: siteId, access_token: token })));
  ws.on('message', raw => {
    let packet;
    try { packet = JSON.parse(raw.toString()); } catch { return; }
    if (typeof packet.message !== 'string') return;
    // Buffered plugin stdout can contain several structural events in one packet.
    for (const candidate of packet.message.split(/\r?\n/)) {
    let entry;
    try { entry = JSON.parse(candidate); } catch {
      const milestone = candidate.match(/^S17_DISCLOSURE_STEP ([a-z-]{1,60})$/);
      if (!milestone) {
        const stages = [
          [/Creating an optimized production build/, 'application-compilation'],
          [/Compiled successfully/, 'application-compiled'],
          [/Linting and checking validity of types/, 'lint-and-types'],
          [/Generating static pages/, 'static-generation'],
          [/Functions bundling/, 'functions-bundling'],
          [/PASS S22 staging preflight/, 'staging-preflight'],
          [/Failed to compile/, 'compilation-failed'],
        ];
        for (const [pattern, stage] of stages) if (pattern.test(candidate) && !events.has(stage)) {
          events.add(stage); console.log(JSON.stringify({ buildProgress: stage }));
        }
        continue;
      }
      entry = { gate: 's17-disclosure', phase: milestone[1] };
    }
    if (!entry || !/^s(?:0[6-9]|1[0-9]|2[0-4])(?:-[a-z0-9]+){0,3}$/.test(entry.gate || '')) continue;
    const safe = { gate: entry.gate };
    for (const key of ['passed', 'preflightPassed', 'acceptancePassed', 'fixturesWritten', 'hashesVerified', 'controlsPassed', 'fullFlowEquivalent'])
      if (typeof entry[key] === 'boolean') safe[key] = entry[key];
    for (const key of ['phase', 'failedPhase', 'cleanup', 'code', 'location', 'mode', 'run', 'partition', 'servedCommit', 'servedDeployId', 'buildCommit', 'buildDeployId'])
      if (typeof entry[key] === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(entry[key])) safe[key] = entry[key];
    for (const key of ['users', 'workspaces', 'collaborations', 'disclosures', 'actual', 'expected', 'elapsedMs'])
      if (Number.isSafeInteger(entry[key]) && entry[key] >= 0) safe[key] = entry[key];
    const line = JSON.stringify(safe);
    if (!events.has(line)) { events.add(line); console.log(line); }
    }
  });
  ws.on('error', () => { clearTimeout(timer); console.log(JSON.stringify({ logsAvailable: false })); resolve(); });
  ws.on('close', () => { clearTimeout(timer); resolve(); });
});
