import { describe, expect, it, vi } from 'vitest';
import { handleBackgroundRpc } from '../../src/core/background-rpc';
import { lookupIpaBatch } from '../../src/core/dict-client';
import { type LocalStorageLike, OfflineQueueStore } from '../../src/core/queue-store';
import {
  type DualStorage,
  extractOriginPattern,
  loadSettings,
  saveSettings,
} from '../../src/core/settings-store';
import { synthesizeAzureTts } from '../../src/core/tts-client';
import {
  type CompiledNote,
  DEFAULT_SETTINGS,
  NOTE_TYPES,
  STORAGE_KEYS,
} from '../../src/shared/contracts';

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

  it('migrates legacy saved settings without cardMode to speak_chunk and ensures all 4 Anki models on authorize', async () => {
    const legacyLocal: Record<string, unknown> = {
      [STORAGE_KEYS.SETTINGS]: {
        deckName: 'Legacy::Deck',
        apiKey: 'sk-legacy',
        model: 'deepseek-chat',
      },
    };
    const dual: DualStorage = {
      localGet: async (k) => ({ [k]: legacyLocal[k] }),
      localSet: async () => {},
      sessionGet: async () => ({}),
      sessionSet: async () => {},
    };

    const migrated = await loadSettings(dual);
    expect(migrated.cardMode).toBe('speak_chunk');
    expect(migrated.deckName).toBe('Legacy::Deck');
    expect(migrated.apiKey).toBe('sk-legacy');

    const createdModels: string[] = [];
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        action: string;
        params?: Record<string, unknown>;
      };
      if (body.action === 'requestPermission') {
        return new Response(
          JSON.stringify({ result: { permission: 'granted', version: 6 }, error: null }),
          { status: 200 },
        );
      }
      if (body.action === 'modelNames') {
        return new Response(JSON.stringify({ result: [], error: null }), { status: 200 });
      }
      if (body.action === 'createModel') {
        createdModels.push(String(body.params?.modelName ?? ''));
        return new Response(JSON.stringify({ result: { id: createdModels.length }, error: null }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ result: null, error: null }), { status: 200 });
    });

    vi.stubGlobal('fetch', fetchMock);
    try {
      const rpcRes = await handleBackgroundRpc({
        type: 'ANKI_TEST_AND_AUTHORIZE',
        payload: { ankiUrl: 'http://127.0.0.1:8765', ankiApiKey: '' },
      });
      expect(rpcRes.ok).toBe(true);
      expect(createdModels).toHaveLength(4);
      expect(createdModels).toEqual(expect.arrayContaining(Object.values(NOTE_TYPES)));
      expect(createdModels).toContain(NOTE_TYPES.SPEAK_CHUNK);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('catches res.arrayBuffer() errors in Azure TTS, strips XML control chars, coerces null settings, and deduplicates IPA case-insensitively', async () => {
    const brokenStreamFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => {
        throw new Error('stream aborted');
      },
    })) as unknown as typeof fetch;

    const streamRes = await synthesizeAzureTts(
      'Hello \x07world.',
      { region: 'eastus', key: 'az-key', voice: '' },
      brokenStreamFetch,
    );
    expect(streamRes.ok).toBe(false);
    if (!streamRes.ok) expect(streamRes.error.code).toBe('TTS_FAILED_FALLBACK');

    // Control char stripped in SSML & blank voice resolves to default voice
    let sentSsml = '';
    const okFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentSsml = String(init?.body ?? '');
      return new Response(new Uint8Array([1, 2, 3]).buffer, { status: 200 });
    }) as unknown as typeof fetch;
    const okTts = await synthesizeAzureTts(
      'Hi \x00\x07there.',
      { region: 'eastus', key: 'az-key', voice: '' },
      okFetch,
    );
    expect(okTts.ok).toBe(true);
    expect(sentSsml).not.toContain('\x07');
    expect(sentSsml).toContain('en-US-AvaMultilingualNeural');

    // Null persisted fields in chrome.storage.local safely fall back to DEFAULT_SETTINGS
    const nullDual: DualStorage = {
      localGet: async () => ({
        [STORAGE_KEYS.SETTINGS]: {
          azureTtsRegion: null,
          azureTtsKey: null,
          apiKey: null,
          deckName: 'MyDeck',
          presetId: 'nonexistent-preset',
          cardMode: 'invalid_mode',
        },
      }),
      localSet: async () => {},
      sessionGet: async () => ({}),
      sessionSet: async () => {},
    };
    const safeSettings = await loadSettings(nullDual);
    expect(safeSettings.azureTtsRegion).toBe('');
    expect(safeSettings.azureTtsKey).toBe('');
    expect(safeSettings.apiKey).toBe('');
    expect(safeSettings.deckName).toBe('MyDeck');
    expect(safeSettings.presetId).toBe(DEFAULT_SETTINGS.presetId);
    expect(safeSettings.cardMode).toBe('speak_chunk');

    // Cross-deck OfflineQueueStore dedup preserves same note.id in distinct decks & recovers stale syncing
    const queue = new OfflineQueueStore(null);
    const sampleNote = {
      id: 'same-note-id',
      modelName: NOTE_TYPES.SPEAK_CHUNK,
      fields: {},
      tags: [],
      sentencePlainForTts: 'Hi.',
      label: 'hi',
    };
    await queue.enqueue('DeckA', [sampleNote]);
    await queue.enqueue('DeckB', [sampleNote]);
    const queued = await queue.list();
    expect(queued).toHaveLength(2);
    expect(queued.map((x) => `${x.deckName}:${x.id}`)).toEqual([
      'DeckA:same-note-id',
      'DeckB:DeckB::same-note-id',
    ]);
    await queue.updateStatus(queued[0]!.id, 'syncing');
    const rec = await queue.recoverStaleSyncing();
    expect(rec.ok && rec.data).toBe(1);
    expect((await queue.list())[0]?.status).toBe('pending');

    // Case-insensitive IPA dedup fires only 1 fetch for ["Vital", "vital"]
    const dictUrls: string[] = [];
    const dictFetch = vi.fn(async (u: RequestInfo | URL) => {
      dictUrls.push(String(u));
      return new Response(JSON.stringify([{ phonetic: '/ˈvaɪtəl/' }]), { status: 200 });
    }) as unknown as typeof fetch;
    const ipaMap = await lookupIpaBatch(['Vital', 'vital'], dictFetch, 500);
    expect(dictUrls).toHaveLength(1);
    expect(ipaMap).toEqual({ vital: '/ˈvaɪtəl/' });
  });
});
