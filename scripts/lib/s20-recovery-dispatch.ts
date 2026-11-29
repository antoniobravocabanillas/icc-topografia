import assert from 'node:assert/strict';

/** Admission happens before ANY recovery callback, not after its mutations. */
export async function admitS20Recovery<T>(env: Record<string,string|undefined>, dispatch: () => Promise<T>): Promise<T> {
  const active = (key: string) => Boolean(env[key] && env[key] !== 'off');
  if (active('S20_UPLOAD_RECOVERY')) {
    for (const [key,value] of Object.entries(env))
      if (/^S\d+_.*(?:GATE|DIAGNOSTIC_TARGET|RECOVERY)$/.test(key) && key !== 'S20_UPLOAD_RECOVERY')
        assert.ok(!value || value === 'off', 'Conflicting recovery mode before dispatch');
    assert.ok(!active('S17_ACCEPTANCE_PARTITION'), 'Conflicting S17 partition before recovery');
  }
  return dispatch();
}
