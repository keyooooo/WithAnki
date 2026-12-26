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

const SETTINGS_WITH_AZURE: WithAnkiSettings = {
  ...DEFAULT_SETTINGS,
  azureTtsRegion: 'eastus',
  azureTtsKey: 'az-secret',
  azureTtsVoice: 'en-US-AvaMultilingualNeural',
};

describe('import-orchestrator SpeakChunk v2 dual-audio invariants', () => {
  it('deduplicates dual AudioContext and AudioSpoken TTS calls, strips them on offline enqueue, and re-syncs', async () => {
    const addedFields: Array<Record<string, string>> = [];
    let online = true;
    const transport: AnkiTransport = {
      async invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
        if (!online) {
          return {
            ok: false,
            error: { code: 'ANKI_UNREACHABLE', message: 'offline', retryable: true },
          };
        }
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') return { ok: true, data: [NOTE_TYPES.SPEAK_CHUNK] as T };
        if (action === 'modelFieldNames') {
          return { ok: true, data: [...NOTE_TYPE_FIELDS[NOTE_TYPES.SPEAK_CHUNK]] as T };
        }
        if (action === 'canAddNotesWithErrorDetail') {
          const list = (params?.notes as unknown[]) ?? [];
          return { ok: true, data: list.map(() => ({ canAdd: true, error: null })) as T };
        }
        if (action === 'getMediaFilesNames') return { ok: true, data: [] as T };
        if (action === 'storeMediaFile') return { ok: true, data: String(params?.filename) as T };
        if (action === 'addNote') {
          const note = params?.note as { fields: Record<string, string> };
          addedFields.push(note.fields);
          return { ok: true, data: (200 + addedFields.length) as T };
        }
        return { ok: true, data: null as T };
      },
    };

    let ttsSeq = 0;
    const synthesizedSentences: string[] = [];
    const synthesizeTts = vi.fn(async (sentence: string) => {
      ttsSeq += 1;
      synthesizedSentences.push(sentence);
      return {
        ok: true as const,
        data: { filename: `wa_tts_${ttsSeq}.mp3`, base64: 'AAAA' },
      };
    });

    const ctxSentence = 'We often take our health for granted until we lose it.';
    const spokenAnchor = "Don't take your health for granted.";
    const speakNotes: CompiledNote[] = [
      {
        id: 'sp-1',
        modelName: NOTE_TYPES.SPEAK_CHUNK,
        label: 'take ... for granted',
        contextSentenceForTts: ctxSentence,
        sentencePlainForTts: spokenAnchor,
        tags: ['withanki'],
        fields: {
          ChunkKey: 'sp-1',
          EnableContextCard: '1',
          AudioContext: '',
          AudioSpoken: '',
        },
      },
      {
        // Same context sentence AND spoken sentence == context sentence -> 0 extra TTS calls!
        id: 'sp-2',
        modelName: NOTE_TYPES.SPEAK_CHUNK,
        label: 'lose it',
        contextSentenceForTts: ctxSentence,
        sentencePlainForTts: ctxSentence,
        tags: ['withanki'],
        fields: {
          ChunkKey: 'sp-2',
          EnableContextCard: '1',
          AudioContext: '',
          AudioSpoken: '',
        },
      },
      {
        // zh_to_en primary with Card 1 disabled -> only AudioSpoken synthesized, AudioContext stays empty
        id: 'sp-3',
        modelName: NOTE_TYPES.SPEAK_CHUNK,
        label: 'zh-primary',
        contextSentenceForTts: ctxSentence,
        sentencePlainForTts: spokenAnchor,
        tags: ['withanki'],
        fields: {
          ChunkKey: 'sp-3',
          EnableContextCard: '',
          AudioContext: '',
          AudioSpoken: '',
        },
      },
    ];

    const queue = new OfflineQueueStore(null);
    const summary = await runImportBatch(
      'WithAnki::English',
      speakNotes,
      ctxSentence,
      SETTINGS_WITH_AZURE,
      { anki: new AnkiClient(transport), queue, synthesizeTts },
    );

    expect(summary.ttsUsed).toBe('azure');
    // Only 2 unique sentences synthesized across 3 notes (5 audio slots!)
    expect(synthesizeTts).toHaveBeenCalledTimes(2);
    expect(synthesizedSentences).toEqual([spokenAnchor, ctxSentence]);
    expect(addedFields[0]).toMatchObject({
      AudioSpoken: '[sound:wa_tts_1.mp3]',
      AudioContext: '[sound:wa_tts_2.mp3]',
    });
    expect(addedFields[1]).toMatchObject({
      AudioSpoken: '[sound:wa_tts_2.mp3]',
      AudioContext: '[sound:wa_tts_2.mp3]',
    });
    expect(addedFields[2]).toMatchObject({
      AudioSpoken: '[sound:wa_tts_1.mp3]',
      AudioContext: '',
    });

    // Offline enqueue strips AudioContext & AudioSpoken and preserves contextSentenceForTts
    online = false;
    await runImportBatch(
      'WithAnki::English',
      [
        {
          ...speakNotes[0]!,
          fields: {
            ...speakNotes[0]!.fields,
            AudioContext: '[sound:stale.mp3]',
            AudioSpoken: '[sound:stale2.mp3]',
          },
        },
      ],
      ctxSentence,
      SETTINGS_WITH_AZURE,
      { anki: new AnkiClient(transport), queue, synthesizeTts },
    );
    const queued = await queue.list();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.note.fields.AudioContext).toBe('');
    expect(queued[0]!.note.fields.AudioSpoken).toBe('');
    expect(queued[0]!.note.contextSentenceForTts).toBe(ctxSentence);

    // Offline sync re-synthesizes and imports the queued SpeakChunk v2 note cleanly
    online = true;
    const syncRes = await syncOfflineQueueItems(SETTINGS_WITH_AZURE, {
      anki: new AnkiClient(transport),
      queue,
      synthesizeTts,
    });
    expect(syncRes).toEqual({ synced: 1, duplicates: 0, failed: 0, remaining: 0 });
  });

  it('handles partial TTS failure and avoids wasting Azure TTS when Anki disconnects mid-batch', async () => {
    const addedFields: Array<Record<string, string>> = [];
    const partialTransport: AnkiTransport = {
      async invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') return { ok: true, data: [NOTE_TYPES.SPEAK_CHUNK] as T };
        if (action === 'modelFieldNames') {
          return { ok: true, data: [...NOTE_TYPE_FIELDS[NOTE_TYPES.SPEAK_CHUNK]] as T };
        }
        if (action === 'canAddNotesWithErrorDetail') {
          return { ok: true, data: [{ canAdd: true, error: null }] as T };
        }
        if (action === 'getMediaFilesNames') return { ok: true, data: [] as T };
        if (action === 'storeMediaFile') return { ok: true, data: String(params?.filename) as T };
        if (action === 'addNote') {
          const note = params?.note as { fields: Record<string, string> };
          addedFields.push(note.fields);
          return { ok: true, data: 501 as T };
        }
        return { ok: true, data: null as T };
      },
    };
    const partialTts = vi.fn(async (s: string) =>
      s.includes('anchor')
        ? { ok: true as const, data: { filename: 'wa_anchor.mp3', base64: 'AAAA' } }
        : {
            ok: false as const,
            error: { code: 'TTS_FAILED_FALLBACK' as const, message: '429 rate limited' },
          },
    );
    const speakNote: CompiledNote = {
      id: 'part-1',
      modelName: NOTE_TYPES.SPEAK_CHUNK,
      label: 'chunk',
      sentencePlainForTts: 'Spoken anchor.',
      contextSentenceForTts: 'Original webpage sentence.',
      tags: ['withanki'],
      fields: { ChunkKey: 'part-1', EnableContextCard: '1', AudioContext: '', AudioSpoken: '' },
    };

    const partialRes = await runImportBatch(
      'WithAnki::English',
      [speakNote],
      'Original webpage sentence.',
      SETTINGS_WITH_AZURE,
      {
        anki: new AnkiClient(partialTransport),
        queue: new OfflineQueueStore(null),
        synthesizeTts: partialTts,
      },
    );
    expect(partialRes.ttsUsed).toBe('azure');
    expect(partialRes.ttsWarning).toBe('TTS_FAILED_FALLBACK');
    expect(addedFields[0]).toMatchObject({
      AudioSpoken: '[sound:wa_anchor.mp3]',
      AudioContext: '',
    });

    // Mid-batch Anki disconnect during mediaExists -> 0 Azure TTS calls, no misleading ttsWarning, queued offline
    const midDropTransport: AnkiTransport = {
      async invoke<T>(action: string): Promise<Result<T>> {
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') return { ok: true, data: [NOTE_TYPES.SPEAK_CHUNK] as T };
        if (action === 'modelFieldNames') {
          return { ok: true, data: [...NOTE_TYPE_FIELDS[NOTE_TYPES.SPEAK_CHUNK]] as T };
        }
        if (action === 'canAddNotesWithErrorDetail') {
          return { ok: true, data: [{ canAdd: true, error: null }] as T };
        }
        return {
          ok: false,
          error: { code: 'ANKI_UNREACHABLE', message: 'Anki closed', retryable: true },
        };
      },
    };
    const untouchedTts = vi.fn();
    const dropQueue = new OfflineQueueStore(null);
    const dropRes = await runImportBatch(
      'WithAnki::English',
      [speakNote],
      'Original webpage sentence.',
      SETTINGS_WITH_AZURE,
      { anki: new AnkiClient(midDropTransport), queue: dropQueue, synthesizeTts: untouchedTts },
    );
    expect(untouchedTts).not.toHaveBeenCalled();
    expect(dropRes.ttsWarning).toBeUndefined();
    expect(dropRes.ttsUsed).toBe('skipped');
    expect(dropRes.outcomes[0]?.status).toBe('queued_offline');
  });

  it('uses resolved default voice for mediaExists dedup, flushes synced groups immediately, and short-circuits on ANKI_UNREACHABLE', async () => {
    const checkedPatterns: string[] = [];
    const blankVoiceSettings: WithAnkiSettings = {
      ...SETTINGS_WITH_AZURE,
      azureTtsVoice: '',
    };
    const dedupTransport: AnkiTransport = {
      async invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') return { ok: true, data: [NOTE_TYPES.SPEAK_CHUNK] as T };
        if (action === 'modelFieldNames') {
          return { ok: true, data: [...NOTE_TYPE_FIELDS[NOTE_TYPES.SPEAK_CHUNK]] as T };
        }
        if (action === 'canAddNotesWithErrorDetail') {
          return { ok: true, data: [{ canAdd: true, error: null }] as T };
        }
        if (action === 'getMediaFilesNames') {
          const pat = String(params?.pattern ?? '');
          checkedPatterns.push(pat);
          // Pretend media file already exists -> must NOT call synthesizeTts
          return { ok: true, data: [pat] as T };
        }
        if (action === 'addNote') return { ok: true, data: 777 as T };
        return { ok: true, data: null as T };
      },
    };
    const synthSpy = vi.fn();
    const note: CompiledNote = {
      id: 'v-1',
      modelName: NOTE_TYPES.SPEAK_CHUNK,
      label: 'voice-check',
      sentencePlainForTts: 'Keep it simple.',
      contextSentenceForTts: 'Keep it simple.',
      tags: ['withanki'],
      fields: { ChunkKey: 'v-1', EnableContextCard: '1', AudioContext: '', AudioSpoken: '' },
    };
    const res = await runImportBatch(
      'WithAnki::English',
      [note],
      'Keep it simple.',
      blankVoiceSettings,
      {
        anki: new AnkiClient(dedupTransport),
        queue: new OfflineQueueStore(null),
        synthesizeTts: synthSpy,
      },
    );
    expect(res.ttsUsed).toBe('azure');
    expect(synthSpy).not.toHaveBeenCalled();
    // Pattern must match DEFAULT_SETTINGS.azureTtsVoice hash, not empty-string hash
    const { makeAudioFilename } = await import('../../src/shared/contracts');
    expect(checkedPatterns[0]).toBe(
      makeAudioFilename('Keep it simple.', DEFAULT_SETTINGS.azureTtsVoice),
    );

    // Multi-group sync: Group 1 succeeds & is immediately removed; Group 2 hits ANKI_UNREACHABLE -> Group 3 never called
    const queue = new OfflineQueueStore(null);
    await queue.enqueue('DeckA', [
      {
        ...note,
        id: 'g1',
        sentencePlainForTts: 'Sentence one.',
        contextSentenceForTts: 'Sentence one.',
      },
    ]);
    await queue.enqueue('DeckA', [
      {
        ...note,
        id: 'g2',
        sentencePlainForTts: 'Sentence two.',
        contextSentenceForTts: 'Sentence two.',
      },
    ]);
    await queue.enqueue('DeckA', [
      {
        ...note,
        id: 'g3',
        sentencePlainForTts: 'Sentence three.',
        contextSentenceForTts: 'Sentence three.',
      },
    ]);
    let createDeckCalls = 0;
    const partialSyncTransport: AnkiTransport = {
      async invoke<T>(action: string): Promise<Result<T>> {
        if (action === 'createDeck') {
          createDeckCalls += 1;
          if (createDeckCalls >= 2) {
            return {
              ok: false,
              error: { code: 'ANKI_UNREACHABLE', message: 'Anki closed', retryable: true },
            };
          }
          return { ok: true, data: 1 as T };
        }
        if (action === 'modelNames') return { ok: true, data: [NOTE_TYPES.SPEAK_CHUNK] as T };
        if (action === 'modelFieldNames') {
          return { ok: true, data: [...NOTE_TYPE_FIELDS[NOTE_TYPES.SPEAK_CHUNK]] as T };
        }
        if (action === 'canAddNotesWithErrorDetail') {
          return { ok: true, data: [{ canAdd: true, error: null }] as T };
        }
        if (action === 'addNote') return { ok: true, data: 801 as T };
        return { ok: true, data: null as T };
      },
    };
    const syncOut = await syncOfflineQueueItems(DEFAULT_SETTINGS, {
      anki: new AnkiClient(partialSyncTransport),
      queue,
    });
    expect(syncOut).toEqual({ synced: 1, duplicates: 0, failed: 1, remaining: 2 });
    // Short-circuited before Group 3: createDeck called only twice (not 3 times!)
    expect(createDeckCalls).toBe(2);
    const left = await queue.list();
    expect(left.map((x) => `${x.id}:${x.status}`)).toEqual(['g2:failed', 'g3:pending']);

    // Mid-group ANKI_UNREACHABLE short-circuit inside syncOfflineQueueItems (3 notes sharing 1 deck+sentence)
    const midQueue = new OfflineQueueStore(null);
    await midQueue.enqueue('DeckMid', [
      { ...note, id: 'm1', sentencePlainForTts: 'Shared.', contextSentenceForTts: 'Shared.' },
      { ...note, id: 'm2', sentencePlainForTts: 'Shared.', contextSentenceForTts: 'Shared.' },
      { ...note, id: 'm3', sentencePlainForTts: 'Shared.', contextSentenceForTts: 'Shared.' },
    ]);
    let addCalls = 0;
    const midFailTransport: AnkiTransport = {
      async invoke<T>(action: string): Promise<Result<T>> {
        if (action === 'createDeck') return { ok: true, data: 1 as T };
        if (action === 'modelNames') return { ok: true, data: [NOTE_TYPES.SPEAK_CHUNK] as T };
        if (action === 'modelFieldNames') {
          return { ok: true, data: [...NOTE_TYPE_FIELDS[NOTE_TYPES.SPEAK_CHUNK]] as T };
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
        if (action === 'addNote') {
          addCalls += 1;
          if (addCalls === 1) return { ok: true, data: 901 as T };
          return {
            ok: false,
            error: { code: 'ANKI_UNREACHABLE', message: 'Anki closed mid-group', retryable: true },
          };
        }
        return { ok: true, data: null as T };
      },
    };
    const midOut = await syncOfflineQueueItems(DEFAULT_SETTINGS, {
      anki: new AnkiClient(midFailTransport),
      queue: midQueue,
    });
    expect(addCalls).toBe(2); // m3 was NOT sent to addNote after m2 hit ANKI_UNREACHABLE
    expect(midOut).toEqual({ synced: 1, duplicates: 0, failed: 2, remaining: 2 });
    const midLeft = await midQueue.list();
    expect(midLeft.map((x) => `${x.id}:${x.status}`)).toEqual(['m2:failed', 'm3:failed']);
  });
});
