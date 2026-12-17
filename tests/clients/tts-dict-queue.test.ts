import { describe, expect, it, vi } from 'vitest';
import { lookupIpaBatch } from '../../src/core/dict-client';
import { type LocalStorageLike, OfflineQueueStore } from '../../src/core/queue-store';
import {
  type DualStorage,
  extractOriginPattern,
  loadSettings,
  saveSettings,
} from '../../src/core/settings-store';
import { synthesizeAzureTts } from '../../src/core/tts-client';
import { type CompiledNote, DEFAULT_SETTINGS, NOTE_TYPES } from '../../src/shared/contracts';

function makeNote(id: string): CompiledNote {
  return {
    id,
    modelName: NOTE_TYPES.TSC,
    fields: { TargetKey: id, AudioSentence: '[sound:should_be_stripped.mp3]' },
    tags: [],
    sentencePlainForTts: 'Hello world.',
    label: id,
  };
}

describe('Azure TTS, Free Dictionary IPA, OfflineQueueStore, and SettingsStore', () => {
  it('synthesizes Azure TTS MP3 with XML-escaped SSML and degrades cleanly on HTTP error', async () => {
    let sentBody = '';
    const okFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentBody = String(init?.body ?? '');
      return new Response(new Uint8Array([73, 68, 51, 3]).buffer, { status: 200 });
    }) as unknown as typeof fetch;

    const okRes = await synthesizeAzureTts(
      'Tom & Jerry <run>.',
      { region: 'eastus', key: 'az-key', voice: 'en-US-AvaMultilingualNeural' },
      okFetch,
    );
    expect(okRes.ok).toBe(true);
    expect(sentBody).toContain('Tom &amp; Jerry &lt;run&gt;.');
    if (okRes.ok) {
      expect(okRes.data.filename).toMatch(/^wa_tts_[0-9a-f]{12}\.mp3$/);
      expect(okRes.data.base64.length).toBeGreaterThan(0);
    }

    const failFetch = vi.fn(
      async () => new Response('Quota', { status: 429 }),
    ) as unknown as typeof fetch;
    const failRes = await synthesizeAzureTts(
      'Hello.',
      { region: 'eastus', key: 'az-key', voice: 'en-US-AvaMultilingualNeural' },
      failFetch,
    );
    expect(failRes.ok).toBe(false);
    if (!failRes.ok) expect(failRes.error.code).toBe('TTS_FAILED_FALLBACK');
  });

  it('skips multi-word idioms in Free Dictionary IPA lookup and returns single-word IPA', async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      requestedUrls.push(String(url));
      return new Response(JSON.stringify([{ phonetic: '/ˈvaɪtəl/' }]), { status: 200 });
    }) as unknown as typeof fetch;

    const map = await lookupIpaBatch(
      ['vital', 'take ... for granted', 'on the fence'],
      fetchMock,
      500,
    );
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toContain('/vital');
    expect(map).toEqual({ vital: '/ˈvaɪtəl/' });
  });

  it('serializes concurrent offline queue writes, deduplicates by id, and strips AudioSentence', async () => {
    const storeMap: Record<string, unknown> = {};
    const storage: LocalStorageLike = {
      async get(k) {
        return { [k]: storeMap[k] };
      },
      async set(items) {
        await new Promise((r) => setTimeout(r, 5));
        Object.assign(storeMap, items);
      },
    };

    const queue = new OfflineQueueStore(storage);
    await Promise.all([
      queue.enqueue('DeckA', [makeNote('n1'), makeNote('n2')]),
      queue.enqueue('DeckA', [makeNote('n2'), makeNote('n3')]),
    ]);

    const items = await queue.list();
    expect(items.map((i) => i.id)).toEqual(['n1', 'n2', 'n3']);
    expect(items[0]!.note.fields.AudioSentence).toBe('');
  });

  it('keeps API keys exclusively in session storage when sessionOnlyKeys is enabled', async () => {
    const localData: Record<string, unknown> = {};
    const sessionData: Record<string, unknown> = {};
    const dual: DualStorage = {
      localGet: async (k) => ({ [k]: localData[k] }),
      localSet: async (i) => {
        Object.assign(localData, i);
      },
      sessionGet: async (k) => ({ [k]: sessionData[k] }),
      sessionSet: async (i) => {
        Object.assign(sessionData, i);
      },
    };

    await saveSettings(
      { ...DEFAULT_SETTINGS, sessionOnlyKeys: true, apiKey: 'sk-mem-only', azureTtsKey: 'az-mem' },
      dual,
    );
    expect(JSON.stringify(localData)).not.toContain('sk-mem-only');
    expect(JSON.stringify(localData)).not.toContain('az-mem');

    const loaded = await loadSettings(dual);
    expect(loaded.apiKey).toBe('sk-mem-only');
    expect(loaded.azureTtsKey).toBe('az-mem');
    expect(extractOriginPattern('http://localhost:11434/v1')).toBe('http://localhost/*');
  });
});
