/** Deliberately excludes messages, query text, values, URLs, paths and credentials. */
export function partitionFailureMetadata(error: unknown, budgetExceeded = false) {
  const e = error as { code?: unknown; name?: unknown; stack?: unknown; actual?: unknown; expected?: unknown } | null;
  const code = typeof e?.code === 'string' && /^(?:P\d{4}|ERR_ASSERTION|40P01|40001|55P03|57014)$/.test(e.code)
    ? e.code : e?.name === 'TimeoutError' ? 'BROWSER_TIMEOUT' : 'PARTITION_ERROR';
  const result: { code: string; location?: string; actual?: number; expected?: number } = {
    code: budgetExceeded ? 'JOURNEY_BUDGET' : code,
  };
  if (typeof e?.stack === 'string') {
    const match = e.stack.match(/(?:s17-(?:core|partition)-(?:fixture|cleanup|browser)|s17-disclosure-browser|verify-s17-(?:partition|core)|s16-collaboration-browser)\.ts:\d+:\d+/);
    if (match) result.location = match[0];
  }
  if (typeof e?.actual === 'number' && Number.isSafeInteger(e.actual)) result.actual = e.actual;
  if (typeof e?.expected === 'number' && Number.isSafeInteger(e.expected)) result.expected = e.expected;
  return result;
}
