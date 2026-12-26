import { describe, expect, it } from 'vitest';
import {
  DiagnosticsStore,
  redactSecrets,
  type SessionStorageLike,
} from '../../src/core/diagnostics';
import { LIMITS } from '../../src/shared/contracts';

function makeFakeSessionStorage(): SessionStorageLike {
  const data: Record<string, unknown> = {};
  return {
    async get(key: string) {
      return { [key]: data[key] };
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items);
    },
  };
}

describe('diagnostics redaction and bounded ring buffer', () => {
  it('redacts secrets immediately before writing into storage and during export', async () => {
    const store = new DiagnosticsStore(makeFakeSessionStorage());
    const userKey = 'my-super-secret-custom-key-999';
    await store.record(
      {
        ts: 1,
        scope: 'llm',
        action: 'Authorization: Bearer sk-1234567890abcdef123456 failed',
        ok: false,
        durationMs: 120,
        errorCode: 'LLM_AUTH_FAILED',
        meta: {
          apiKey: userKey,
          header: 'Ocp-Apim-Subscription-Key: az-secret-value',
          note: `echo ${userKey} and AIzaSyA12345678901234567890123456`,
        },
      },
      [userKey],
    );

    const list = await store.list();
    expect(list).toHaveLength(1);
    const serialized = JSON.stringify(list[0]);
    expect(serialized).not.toContain(userKey);
    expect(serialized).not.toContain('sk-1234567890abcdef123456');
    expect(serialized).not.toContain('az-secret-value');
    expect(serialized).not.toContain('AIzaSyA12345678901234567890123456');

    const exported = await store.exportRedactedJson([userKey]);
    expect(exported).not.toContain(userKey);
    expect(redactSecrets('sk-ant-api03-abcdef123456')).toBe('[REDACTED]');
  });

  it('caps stored events at MAX_DIAGNOSTIC_EVENTS (50)', async () => {
    const store = new DiagnosticsStore(makeFakeSessionStorage());
    for (let i = 0; i < LIMITS.MAX_DIAGNOSTIC_EVENTS + 15; i += 1) {
      await store.record({ ts: i, scope: 'ui', action: `ev-${i}`, ok: true, durationMs: 1 });
    }
    const list = await store.list();
    expect(list).toHaveLength(LIMITS.MAX_DIAGNOSTIC_EVENTS);
    expect(list[0]!.action).toBe('ev-15');
    expect(list[list.length - 1]!.action).toBe(`ev-${LIMITS.MAX_DIAGNOSTIC_EVENTS + 14}`);
  });

  it('serializes concurrent record() calls and redacts Gemini headers & base64 Bearer tokens', async () => {
    const storeMap: Record<string, unknown> = {};
    const store = new DiagnosticsStore({
      async get(k) {
        return { [k]: storeMap[k] };
      },
      async set(items) {
        await new Promise((r) => setTimeout(r, 4));
        Object.assign(storeMap, items);
      },
    });

    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        store.record({
          ts: i,
          scope: 'llm',
          action: `evt-${i} x-goog-api-key: gm_secret_99 Bearer abc+/=def123== {"apiKey":"json_secret_7"} Authorization: Basic dXNlcjpwYXNz`,
          ok: true,
          durationMs: i,
        }),
      ),
    );
    const events = await store.list();
    expect(events).toHaveLength(6);
    const exported = await store.exportRedactedJson();
    expect(exported).not.toContain('gm_secret_99');
    expect(exported).not.toContain('abc+/=def123==');
    expect(exported).not.toContain('json_secret_7');
    expect(exported).not.toContain('dXNlcjpwYXNz');

    // clear() serializes behind in-flight record() instead of letting stale record() resurrect logs
    const pRecord = store.record({
      ts: 99,
      scope: 'ui',
      action: 'before-clear',
      ok: true,
      durationMs: 1,
    });
    const pClear = store.clear();
    await Promise.all([pRecord, pClear]);
    expect(await store.list()).toEqual([]);
  });
});
