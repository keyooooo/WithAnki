import { describe, expect, it, vi } from 'vitest';
import { AnkiClient, LegacyV6AnkiTransport } from '../../src/core/anki-client';
import { type CompiledNote, NOTE_TYPE_FIELDS, NOTE_TYPES } from '../../src/shared/contracts';

function mockJsonFetch(
  handler: (body: { action: string; params?: Record<string, unknown> }) => unknown,
) {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
      action: string;
      params?: Record<string, unknown>;
    };
    const payload = handler(parsed);
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

describe('AnkiClient (Legacy v6)', () => {
  it('creates Cloze model with isCloze: true when missing and never overwrites CSS when present', async () => {
    const calls: { action: string; params?: Record<string, unknown> }[] = [];
    const fetchMock = mockJsonFetch((body) => {
      calls.push(body);
      if (body.action === 'modelNames') return { result: [NOTE_TYPES.TSC], error: null };
      if (body.action === 'modelFieldNames') {
        return { result: [...NOTE_TYPE_FIELDS[NOTE_TYPES.TSC]], error: null };
      }
      if (body.action === 'createModel') return { result: { id: 1 }, error: null };
      return { result: null, error: null };
    });

    const client = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', fetchMock),
    );

    // Existing TSC model should only check fields, never call updateModelStyling
    const tscRes = await client.ensureNoteType(NOTE_TYPES.TSC);
    expect(tscRes.ok).toBe(true);
    expect(calls.some((c) => c.action === 'updateModelStyling')).toBe(false);

    // Missing Cloze model must be created with isCloze: true
    const clozeRes = await client.ensureNoteType(NOTE_TYPES.GRAMMAR_CLOZE);
    expect(clozeRes.ok).toBe(true);
    const createCall = calls.find((c) => c.action === 'createModel');
    expect(createCall?.params?.isCloze).toBe(true);
    expect(createCall?.params?.modelName).toBe(NOTE_TYPES.GRAMMAR_CLOZE);
  });

  it('returns ANKI_MODEL_SCHEMA_MISMATCH if existing note type is missing required fields', async () => {
    const fetchMock = mockJsonFetch((body) => {
      if (body.action === 'modelNames') return { result: [NOTE_TYPES.TSC], error: null };
      if (body.action === 'modelFieldNames')
        return { result: ['TargetKey', 'SentencePlain'], error: null };
      return { result: null, error: null };
    });

    const client = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', fetchMock),
    );
    const res = await client.ensureNoteType(NOTE_TYPES.TSC);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('ANKI_MODEL_SCHEMA_MISMATCH');
    }
  });

  it('distinguishes same-sentence duplicate from other-sentence existing lemma across TSC and SpeakChunk in one multi call', async () => {
    const queries: string[] = [];
    const fetchMock = mockJsonFetch((body) => {
      if (body.action === 'multi') {
        const actions = (body.params?.actions as Array<{ params?: { query?: string } }>) ?? [];
        for (const a of actions) queries.push(a.params?.query ?? '');
        // lemma 1 ("take"): same=[101], all=[101, 202] -> both true
        // lemma 2 ("vital"): same=[], all=[303] -> same false, other true
        return { result: [[101], [101, 202], [], [303]], error: null };
      }
      return { result: null, error: null };
    });

    const client = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', fetchMock),
    );
    const res = await client.findLemmaStatuses('We take this vital lesson.', ['take', 'vital']);
    expect(res.ok).toBe(true);
    expect(queries[0]).toContain(NOTE_TYPES.TSC);
    expect(queries[0]).toContain(NOTE_TYPES.SPEAK_CHUNK);
    expect(queries[0]).toContain('ChunkKey:');
    expect(queries[1]).toContain('ChunkDisplay:');
    if (res.ok) {
      expect(res.data.take).toEqual({ sameSentenceExists: true, otherSentenceExists: true });
      expect(res.data.vital).toEqual({ sameSentenceExists: false, otherSentenceExists: true });
    }
  });

  it('creates WithAnki_SpeakChunk_v2 with 2 card templates and isCloze: false', async () => {
    let createdModel: Record<string, unknown> | undefined;
    const fetchMock = mockJsonFetch((body) => {
      if (body.action === 'modelNames') return { result: [], error: null };
      if (body.action === 'createModel') {
        createdModel = body.params;
        return { result: { id: 9 }, error: null };
      }
      return { result: null, error: null };
    });

    const client = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', fetchMock),
    );
    const res = await client.ensureNoteType(NOTE_TYPES.SPEAK_CHUNK);
    expect(res.ok).toBe(true);
    expect(createdModel?.modelName).toBe(NOTE_TYPES.SPEAK_CHUNK);
    expect(createdModel?.isCloze).toBe(false);
    expect(createdModel?.cardTemplates).toHaveLength(2);
  });

  it('classifies unreachable network, editor lock, and duplicate errors stably', async () => {
    const failFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const offlineClient = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', failFetch),
    );
    const offlineRes = await offlineClient.requestPermission();
    expect(offlineRes.ok).toBe(false);
    if (!offlineRes.ok) expect(offlineRes.error.code).toBe('ANKI_UNREACHABLE');

    const lockFetch = mockJsonFetch(() => ({
      result: null,
      error: 'Note is currently being edited',
    }));
    const lockClient = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', lockFetch),
    );
    const dummyNote: CompiledNote = {
      id: 'k1',
      modelName: NOTE_TYPES.TSC,
      fields: { TargetKey: 'k1' },
      tags: [],
      sentencePlainForTts: 'Hi.',
      label: 'hi',
    };
    const lockRes = await lockClient.addNoteSingle('Deck', dummyNote);
    expect(lockRes.ok).toBe(false);
    if (!lockRes.ok) expect(lockRes.error.code).toBe('ANKI_EDITOR_LOCKED');
  });

  it('invokes fetch unbound (never as a method on LegacyV6AnkiTransport) to prevent Blink WorkerGlobalScope Illegal invocation', async () => {
    // Emulate Chromium ServiceWorkerGlobalScope.fetch WebIDL brand check
    function strictWebIdlFetch(this: unknown): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation");
      }
      return Promise.resolve(
        new Response(JSON.stringify({ result: { permission: 'granted' }, error: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }

    const client = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', strictWebIdlFetch as typeof fetch),
    );
    const res = await client.requestPermission();
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.permission).toBe('granted');
  });

  it('propagates apiKey into multi sub-actions, surfaces sub-action errors, escapes * and _, and encodes & at write boundary', async () => {
    let sentMulti: Record<string, unknown> = {};
    let sentAddNote: Record<string, unknown> = {};
    const fetchMock = mockJsonFetch((body) => {
      if (body.action === 'multi') {
        sentMulti = body;
        return {
          result: [{ result: null, error: 'valid api key must be provided' }, []],
          error: null,
        };
      }
      if (body.action === 'addNote') {
        sentAddNote = body;
        return { result: 999, error: null };
      }
      return { result: null, error: null };
    });

    const client = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', 'secret-anki-key', fetchMock),
    );
    const dupRes = await client.findLemmaStatuses('Check max_tokens * 2.', ['max_tokens*']);
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) expect(dupRes.error.code).toBe('ANKI_PERMISSION_DENIED');

    const actions = (sentMulti.params as { actions: Array<Record<string, unknown>> }).actions;
    expect(actions[0]?.key).toBe('secret-anki-key');
    expect(String(((actions[1]?.params ?? {}) as { query?: string }).query ?? '')).toContain(
      'max\\_tokens\\*',
    );

    const addRes = await client.addNoteSingle('WithAnki::English', {
      id: 'k1',
      modelName: NOTE_TYPES.TSC,
      fields: {
        TargetKey: 'r&d | #123456',
        TargetDisplay: 'R&D',
        SentenceMarked: 'Check <mark class="wa-hl">R&amp;D</mark> &lt;5&gt;.',
        SentencePlain: 'Check R&D <5>.',
        SpokenPlain: 'Use List<String> & more.',
        SourceMeta: 'https://example.com?a=1&copy=2',
      },
      tags: [],
      sentencePlainForTts: 'Check R&D <5>.',
      label: 'R&D',
    });
    expect(addRes.ok).toBe(true);
    const notePayload = (
      sentAddNote.params as {
        note: { fields: Record<string, string>; options: Record<string, unknown> };
      }
    ).note;
    expect(notePayload.fields.TargetDisplay).toBe('R&amp;D');
    expect(notePayload.fields.SourceMeta).toBe('https://example.com?a=1&amp;copy=2');
    // Plain TTS display fields are HTML-escaped at write boundary to prevent XSS & {{tts}} tag stripping
    expect(notePayload.fields.SentencePlain).toBe('Check R&amp;D &lt;5&gt;.');
    expect(notePayload.fields.SpokenPlain).toBe('Use List&lt;String&gt; &amp; more.');
    // Already-escaped HTML and keys are NOT double-escaped
    expect(notePayload.fields.SentenceMarked).toBe(
      'Check <mark class="wa-hl">R&amp;D</mark> &lt;5&gt;.',
    );
    expect(notePayload.fields.TargetKey).toBe('r&d | #123456');
    expect(notePayload.options.duplicateScopeOptions).toEqual({
      deckName: 'WithAnki::English',
      checkChildren: true,
    });

    // findLemmaStatuses queries both HTML-escaped and legacy raw forms when lemma has apostrophe
    let apostropheQuery = '';
    const legacyFetch = mockJsonFetch((body) => {
      if (body.action === 'multi') {
        const acts = (body.params as { actions: Array<{ params: { query: string } }> }).actions;
        apostropheQuery = acts[1]?.params.query ?? '';
        return { result: [[], [901]], error: null };
      }
      return { result: null, error: null };
    });
    const legacyClient = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', legacyFetch),
    );
    const apoRes = await legacyClient.findLemmaStatuses("We don't mind x < 5.", ["don't"]);
    expect(apoRes.ok).toBe(true);
    expect(apostropheQuery).toContain('TargetDisplay:don&#39;t');
    expect(apostropheQuery).toContain("TargetDisplay:don't");
  });

  it('classifies deck name containing "Editorials" safely, treats "collection is not available" as lock, and aborts on timeout', async () => {
    const deckErrFetch = mockJsonFetch(() => ({
      result: null,
      error: 'deck was not found: English::Editorials',
    }));
    const deckClient = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', deckErrFetch),
    );
    const deckRes = await deckClient.ensureDeck('English::Editorials');
    expect(deckRes.ok).toBe(false);
    if (!deckRes.ok) expect(deckRes.error.code).toBe('ANKI_UNKNOWN_ERROR');

    const colErrFetch = mockJsonFetch(() => ({
      result: null,
      error: 'collection is not available',
    }));
    const colClient = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', colErrFetch),
    );
    const colRes = await colClient.ensureDeck('WithAnki::English');
    expect(colRes.ok).toBe(false);
    if (!colRes.ok) expect(colRes.error.code).toBe('ANKI_EDITOR_LOCKED');

    const hangFetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('timeout abort')));
        }),
    ) as unknown as typeof fetch;
    const timeoutClient = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', hangFetch, 20),
    );
    const timeoutRes = await timeoutClient.ensureDeck('WithAnki::English');
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) expect(timeoutRes.error.code).toBe('ANKI_UNREACHABLE');

    // Mid-body res.json() timeout must ALSO classify as retryable ANKI_UNREACHABLE (not ANKI_UNKNOWN_ERROR)
    const bodyHangFetch = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) =>
        ({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(new Error('body timeout')));
            }),
        }) as unknown as Response,
    ) as unknown as typeof fetch;
    const bodyTimeoutClient = new AnkiClient(
      new LegacyV6AnkiTransport('http://127.0.0.1:8765', '', bodyHangFetch, 20),
    );
    const bodyTimeoutRes = await bodyTimeoutClient.ensureDeck('WithAnki::English');
    expect(bodyTimeoutRes.ok).toBe(false);
    if (!bodyTimeoutRes.ok) {
      expect(bodyTimeoutRes.error.code).toBe('ANKI_UNREACHABLE');
      expect(bodyTimeoutRes.error.retryable).toBe(true);
    }
  });
});
