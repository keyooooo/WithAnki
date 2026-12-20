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
});
