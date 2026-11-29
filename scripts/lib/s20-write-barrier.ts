import assert from 'node:assert/strict';

/** An aborted client request is not proof that a hosted writer has stopped. */
export class S20WriteBarrier {
  private readonly pending = new Set<object>();
  private uncertain = false;
  begin(token: object) { this.pending.add(token); }
  complete(token: object) { this.pending.delete(token); }
  failed(token: object) { if (this.pending.has(token)) this.uncertain = true; }
  async mutation<T>(operation: () => Promise<T>): Promise<T> {
    const token = {}; this.begin(token);
    try { const result = await operation(); this.complete(token); return result; }
    catch (error) { this.failed(token); throw error; }
  }
  async cleanup(operation: () => Promise<void>) {
    assert.ok(!this.uncertain && this.pending.size === 0, 'Unconfirmed hosted writer; retain fixtures for later recovery');
    await operation();
  }
}
