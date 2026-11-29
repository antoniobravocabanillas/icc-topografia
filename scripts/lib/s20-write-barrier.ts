import assert from 'node:assert/strict';

export type S20Phase = 'preflight' | 'fixture' | 'login' | 'partial-upload' | 'reload-pending' |
  'retry' | 'durability' | 'replay' | 'reload-complete' | 'close' | 'cleanup' | 'disconnect' | 'receipt';
export type S20WriteCategory = 'api-login' | 'api-replay' | 'api-auth' | 'api-create' |
  'api-evidence' | 'api-other' | 'rsc-unknown' | 'page-other' | 'unspecified';
type Lifecycle = 'phase' | 'begin' | 'response-success' | 'response-other' | 'finished' | 'failed' |
  'drain' | 'drained' | 'deadline' | 'cleanup-denied';

/** Classification is diagnostic only. Next-Action is never proof of read-only behavior. */
export function s20PageWriteCategory(request: { url(): string; method(): string; headers(): Record<string, string> }, origin: string): S20WriteCategory | undefined {
  const url = new URL(request.url());
  if (url.origin !== origin || !['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method())) return;
  if (url.pathname.startsWith('/api/auth/')) return 'api-auth';
  if (url.pathname === '/api/terraqo/worklog') return 'api-create';
  if (/^\/api\/terraqo\/worklog\/[^/]+\/evidence$/.test(url.pathname)) return 'api-evidence';
  if (url.pathname.startsWith('/api/')) return 'api-other';
  if (request.method() === 'POST' && request.headers()['next-action']) return 'rsc-unknown';
  return 'page-other';
}

/** An aborted client request is not proof that a hosted writer has stopped. */
export class S20WriteBarrier {
  private readonly pending = new Map<object, { category: S20WriteCategory; done: Promise<void>; resolve: () => void }>();
  private readonly finishing = new Set<Promise<void>>();
  private uncertain = false;
  private phase: S20Phase = 'preflight';
  private readonly startedAt = performance.now();
  private sequence = 0;
  private readonly events: Array<{ sequence: number; elapsedMs: number; phase: S20Phase; event: Lifecycle; category?: S20WriteCategory }> = [];
  private record(event: Lifecycle, category?: S20WriteCategory) {
    this.events.push({ sequence: ++this.sequence, elapsedMs: Math.floor(performance.now() - this.startedAt),
      phase: this.phase, event, ...(category ? { category } : {}) });
    if (this.events.length > 96) this.events.shift();
  }
  setPhase(phase: S20Phase) { this.phase = phase; this.record('phase'); }
  diagnostics() {
    const pending: Partial<Record<S20WriteCategory, number>> = {};
    for (const entry of this.pending.values()) pending[entry.category] = (pending[entry.category] ?? 0) + 1;
    return { phase: this.phase, uncertain: this.uncertain, pending, finishing: this.finishing.size,
      droppedEvents: this.sequence - this.events.length, events: this.events.map(event => ({ ...event })) };
  }
  begin(token: object, category: S20WriteCategory = 'unspecified') {
    if (this.pending.has(token)) return;
    let resolve!: () => void;
    const done = new Promise<void>(finish => { resolve = finish; });
    this.pending.set(token, { category, done, resolve }); this.record('begin', category);
  }
  complete(token: object) {
    const entry = this.pending.get(token);
    if (!entry) return;
    this.record('finished', entry.category); entry.resolve(); this.pending.delete(token);
  }
  failed(token: object) {
    const entry = this.pending.get(token);
    if (!entry) return;
    this.uncertain = true; this.record('failed', entry.category);
    entry.resolve(); this.pending.delete(token);
  }
  response(token: object, successful: boolean, finished: () => Promise<Error | null>) {
    const entry = this.pending.get(token);
    if (!entry) return;
    this.record(successful ? 'response-success' : 'response-other', entry.category);
    // Playwright exposes finished() on Response, not Request. Headers (even 200)
    // are insufficient: explicitly await body completion before reload/close.
    const task = (async () => {
      try {
        const error = await finished();
        if (error) throw error;
        this.complete(token);
      } catch {
        // requestfinished may already have removed the token. Never erase a
        // subsequently observed transport failure or include its raw message.
        this.uncertain = true; this.record('failed', entry.category); this.failed(token);
      }
    })();
    this.finishing.add(task);
    void task.then(() => this.finishing.delete(task));
  }
  async settle(timeoutMs = 15000) {
    assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 15000);
    this.record('drain');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.uncertain = true; this.record('deadline');
        reject(new Error('S20 writer drain deadline; retain fixtures'));
      }, timeoutMs);
    });
    try {
      // Re-check because another writer can begin while a response is finishing.
      while (this.pending.size || this.finishing.size) {
        await Promise.race([Promise.all([...this.pending.values()].map(entry => entry.done).concat([...this.finishing])), deadline]);
      }
      this.assertSettled(); this.record('drained');
    } finally { clearTimeout(timer); }
  }
  async mutation<T>(operation: () => Promise<T>, category: S20WriteCategory = 'unspecified'): Promise<T> {
    const token = {}; this.begin(token, category);
    try { const result = await operation(); this.complete(token); return result; }
    catch (error) { this.failed(token); throw error; }
  }
  private assertSettled() {
    assert.ok(!this.uncertain && this.pending.size === 0 && this.finishing.size === 0,
      'Unconfirmed hosted writer; retain fixtures for later recovery');
  }
  async cleanup(operation: () => Promise<void>) {
    try { this.assertSettled(); } catch (error) { this.record('cleanup-denied'); throw error; }
    await operation();
  }
}

type FailureStage = 'journey' | 'drain' | 'close' | 'cleanup' | 'disconnect' | 'receipt';
type FailureDiagnostic = { stage: FailureStage; phase: S20Phase; kind: 'assertion' | 'timeout' | 'error' | 'unknown';
  site?: { file: string; line: number; column: number } };
/** Preserve the exact thrown value, but only expose fixed categories in artifacts/logs. */
export class S20Failures {
  private first: { error: unknown } | undefined;
  private readonly failures: FailureDiagnostic[] = [];
  capture(error: unknown, stage: FailureStage, phase: S20Phase) {
    this.first ??= { error };
    const kind = error instanceof assert.AssertionError ? 'assertion' :
      error instanceof Error ? (error.name === 'TimeoutError' ? 'timeout' : 'error') : 'unknown';
    // No raw stack/message, absolute path, URL, assertion values or SQL. Only
    // a source location in these three allowlisted harness files is retained.
    const location = error instanceof Error ? error.stack?.split('\n').slice(1)
      .map(line => /^\s+at .*[/\\](test-s20-partial-upload-browser\.ts|test-s20-write-barrier\.ts|s20-write-barrier\.ts):(\d+):(\d+)\)?$/.exec(line))
      .find(match => match !== null) : undefined;
    this.failures.push({ stage, phase, kind, ...(location ? {
      site: { file: location[1], line: Number(location[2]), column: Number(location[3]) },
    } : {}) });
  }
  diagnostics() { return this.failures.map(failure => ({ ...failure, ...(failure.site ? { site: { ...failure.site } } : {}) })); }
  throwIfAny() { if (this.first) throw this.first.error; }
}
