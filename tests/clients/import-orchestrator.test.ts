import { describe, expect, it, vi } from 'vitest';
import { AnkiClient, type AnkiTransport } from '../../src/core/anki-client';
import { runImportBatch, syncOfflineQueueItems } from '../../src/core/import-orchestrator';
import { OfflineQueueStore } from '../../src/core/queue-store';
import {
  type CompiledNote,
  DEFAULT_SETTINGS,
  NOTE_TYPE_FIELDS,
  NOTE_TYPES,
  type Result,
  type WithAnkiSettings,
} from '../../src/shared/contracts';

function makeNotes(count: number): CompiledNote[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `key-${idx}`,
    modelName: idx === count - 1 && count === 3 ? NOTE_TYPES.GRAMMAR_CLOZE : NOTE_TYPES.TSC,
    label: `item-${idx}`,
    sentencePlainForTts: 'We take freedom for granted.',
    tags: ['withanki'],
    fields: {
      TargetKey: `key-${idx}`,
      AudioSentence: '',
    },
  }));
}

const SETTINGS_WITH_AZURE: WithAnkiSettings = {
  ...DEFAULT_SETTINGS,
  azureTtsRegion: 'eastus',
  azureTtsKey: 'az-secret',
  azureTtsVoice: 'en-US-AvaMultilingualNeural',
};

describe('import-orchestrator invariants', () => {
  it('calls Azure TTS 0 times when all notes are already duplicates in Anki', async () => {
    const transport: AnkiTransport = {
      async invoke<T>(action: string): Promise<Result<T>> {
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') return { ok: true, data: [NOTE_TYPES.TSC] as T };
        if (action === 'modelFieldNames')
          return { ok: true, data: [...NOTE_TYPE_FIELDS[NOTE_TYPES.TSC]] as T };
        if (action === 'canAddNotesWithErrorDetail') {
          return {
            ok: true,
            data: [{ canAdd: false, error: 'cannot create note because it is a duplicate' }] as T,
          };
        }
        return { ok: true, data: null as T };
      },
    };
    const synthesizeTts = vi.fn();

    const summary = await runImportBatch(
      'WithAnki::English',
      makeNotes(1),
      'We take freedom for granted.',
      SETTINGS_WITH_AZURE,
      { anki: new AnkiClient(transport), queue: new OfflineQueueStore(null), synthesizeTts },
    );

    expect(synthesizeTts).not.toHaveBeenCalled();
    expect(summary.ttsUsed).toBe('skipped');
    expect(summary.outcomes[0]?.status).toBe('duplicate');
  });

  it('calls Azure TTS exactly 1 time for 3 notes from the same sentence and shares the [sound:...] tag', async () => {
    const addedAudioFields: string[] = [];
    const transport: AnkiTransport = {
      async invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') {
          return { ok: true, data: [NOTE_TYPES.TSC, NOTE_TYPES.GRAMMAR_CLOZE] as T };
        }
        if (action === 'modelFieldNames') {
          const name = params?.modelName as keyof typeof NOTE_TYPE_FIELDS;
          return { ok: true, data: [...NOTE_TYPE_FIELDS[name]] as T };
        }
        if (action === 'canAddNotesWithErrorDetail') {
          return {
            ok: true,
            data: [
              { canAdd: true, error: null },
              { canAdd: true, error: null },
              { canAdd: true, error: null },
            ] as T,
          };
        }
        if (action === 'getMediaFilesNames') return { ok: true, data: [] as T };
        if (action === 'storeMediaFile') return { ok: true, data: String(params?.filename) as T };
        if (action === 'addNote') {
          const note = params?.note as { fields: Record<string, string> };
          addedAudioFields.push(note.fields.AudioSentence ?? '');
          return { ok: true, data: 100 as T };
        }
        return { ok: true, data: null as T };
      },
    };
    const synthesizeTts = vi.fn(async () => ({
      ok: true as const,
      data: { filename: 'wa_tts_shared.mp3', base64: 'AAAA' },
    }));

    const summary = await runImportBatch(
      'WithAnki::English',
      makeNotes(3),
      'We take freedom for granted.',
      SETTINGS_WITH_AZURE,
      {
        anki: new AnkiClient(transport),
        queue: new OfflineQueueStore(null),
        synthesizeTts,
        checkMultiCardTip: async () => false,
      },
    );

    expect(synthesizeTts).toHaveBeenCalledTimes(1);
    expect(summary.ttsUsed).toBe('azure');
    expect(summary.showMultiCardTip).toBe(true);
    expect(addedAudioFields).toEqual([
      '[sound:wa_tts_shared.mp3]',
      '[sound:wa_tts_shared.mp3]',
      '[sound:wa_tts_shared.mp3]',
    ]);
  });

  it('queues notes offline when Anki is unreachable and syncs them cleanly once Anki returns', async () => {
    let online = false;
    const transport: AnkiTransport = {
      async invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
        if (!online) {
          return {
            ok: false,
            error: { code: 'ANKI_UNREACHABLE', message: 'offline', retryable: true },
          };
        }
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') return { ok: true, data: [NOTE_TYPES.TSC] as T };
        if (action === 'modelFieldNames')
          return { ok: true, data: [...NOTE_TYPE_FIELDS[NOTE_TYPES.TSC]] as T };
        if (action === 'canAddNotesWithErrorDetail') {
          const list = (params?.notes as unknown[]) ?? [];
          return { ok: true, data: list.map(() => ({ canAdd: true, error: null })) as T };
        }
        if (action === 'addNote') return { ok: true, data: 42 as T };
        return { ok: true, data: null as T };
      },
    };

    const queue = new OfflineQueueStore(null);
    const anki = new AnkiClient(transport);

    const offlineSummary = await runImportBatch(
      'WithAnki::English',
      makeNotes(2),
      'We take freedom for granted.',
      DEFAULT_SETTINGS,
      { anki, queue },
    );
    expect(offlineSummary.outcomes.every((o) => o.status === 'queued_offline')).toBe(true);
    expect(await queue.list()).toHaveLength(2);

    online = true;
    const syncRes = await syncOfflineQueueItems(DEFAULT_SETTINGS, { anki, queue });
    expect(syncRes).toEqual({ synced: 2, duplicates: 0, failed: 0, remaining: 0 });
  });

  it('reports QUEUE_STORAGE_ERROR instead of queued_offline when offline enqueue fails', async () => {
    const offlineTransport: AnkiTransport = {
      async invoke<T>(): Promise<Result<T>> {
        return {
          ok: false,
          error: { code: 'ANKI_UNREACHABLE', message: 'offline', retryable: true },
        };
      },
    };
    const brokenQueue = new OfflineQueueStore({
      async get() {
        throw new Error('QuotaExceededError');
      },
      async set() {
        throw new Error('QuotaExceededError');
      },
    });

    const summary = await runImportBatch(
      'WithAnki::English',
      makeNotes(1),
      'We take freedom for granted.',
      DEFAULT_SETTINGS,
      { anki: new AnkiClient(offlineTransport), queue: brokenQueue },
    );

    expect(summary.outcomes[0]?.status).toBe('failed');
    expect(summary.outcomes[0]?.errorCode).toBe('QUEUE_STORAGE_ERROR');
  });

  it('queues mid-batch ANKI_EDITOR_LOCKED notes offline without rolling back healthy siblings', async () => {
    let addCalls = 0;
    const transport: AnkiTransport = {
      async invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') return { ok: true, data: [NOTE_TYPES.TSC] as T };
        if (action === 'modelFieldNames')
          return { ok: true, data: [...NOTE_TYPE_FIELDS[NOTE_TYPES.TSC]] as T };
        if (action === 'canAddNotesWithErrorDetail') {
          const list = (params?.notes as unknown[]) ?? [];
          return { ok: true, data: list.map(() => ({ canAdd: true, error: null })) as T };
        }
        if (action === 'addNote') {
          addCalls += 1;
          if (addCalls === 2) {
            return {
              ok: false,
              error: {
                code: 'ANKI_EDITOR_LOCKED',
                message: 'note is currently being edited',
                retryable: true,
              },
            };
          }
          return { ok: true, data: (100 + addCalls) as T };
        }
        return { ok: true, data: null as T };
      },
    };

    const queue = new OfflineQueueStore(null);
    const summary = await runImportBatch(
      'WithAnki::English',
      makeNotes(2),
      'We take freedom for granted.',
      DEFAULT_SETTINGS,
      { anki: new AnkiClient(transport), queue },
    );

    expect(summary.outcomes[0]?.status).toBe('imported');
    expect(summary.outcomes[1]?.status).toBe('queued_offline');
    expect(summary.outcomes[1]?.errorCode).toBe('ANKI_EDITOR_LOCKED');
    expect(await queue.list()).toHaveLength(1);
  });

  it('batch-enqueues remaining siblings on mid-batch ANKI_UNREACHABLE and marks failed without re-enqueue during offline sync', async () => {
    let addCalls = 0;
    const midCrashTransport: AnkiTransport = {
      async invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') {
          return { ok: true, data: [NOTE_TYPES.TSC, NOTE_TYPES.GRAMMAR_CLOZE] as T };
        }
        if (action === 'modelFieldNames') {
          const name = params?.modelName as keyof typeof NOTE_TYPE_FIELDS;
          return { ok: true, data: [...NOTE_TYPE_FIELDS[name]] as T };
        }
        if (action === 'canAddNotesWithErrorDetail') {
          const list = (params?.notes as unknown[]) ?? [];
          return { ok: true, data: list.map(() => ({ canAdd: true, error: null })) as T };
        }
        if (action === 'addNote') {
          addCalls += 1;
          if (addCalls === 1) return { ok: true, data: 101 as T };
          return {
            ok: false,
            error: { code: 'ANKI_UNREACHABLE', message: 'Anki closed', retryable: true },
          };
        }
        return { ok: true, data: null as T };
      },
    };

    const queue = new OfflineQueueStore(null);
    const summary = await runImportBatch(
      'WithAnki::English',
      makeNotes(3),
      'We take freedom for granted.',
      DEFAULT_SETTINGS,
      { anki: new AnkiClient(midCrashTransport), queue },
    );

    // Stops immediately after 2nd addNote fails unreachable; queues notes #2 and #3 in one shot
    expect(addCalls).toBe(2);
    expect(summary.outcomes.map((o) => o.status)).toEqual([
      'imported',
      'queued_offline',
      'queued_offline',
    ]);
    expect(await queue.list()).toHaveLength(2);

    // Syncing while Anki stays locked/unreachable must NOT re-enqueue or loop; marks failed + lastErrorCode
    const lockedTransport: AnkiTransport = {
      async invoke<T>(): Promise<Result<T>> {
        return {
          ok: false,
          error: { code: 'ANKI_EDITOR_LOCKED', message: 'editor locked', retryable: true },
        };
      },
    };
    const syncRes = await syncOfflineQueueItems(DEFAULT_SETTINGS, {
      anki: new AnkiClient(lockedTransport),
      queue,
    });
    expect(syncRes).toEqual({ synced: 0, duplicates: 0, failed: 2, remaining: 2 });
    const remaining = await queue.list();
    expect(remaining).toHaveLength(2);
    expect(
      remaining.every((r) => r.status === 'failed' && r.lastErrorCode === 'ANKI_EDITOR_LOCKED'),
    ).toBe(true);
  });
});
