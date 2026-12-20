import {
  type AnkiDupStatus,
  type AppError,
  type CompiledNote,
  makeTargetKey,
  NOTE_TYPES,
  type NoteTypeName,
  type Result,
} from '../shared/contracts';
import { ANKI_TEMPLATES } from '../shared/templates';

export interface AnkiTransport {
  invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>>;
}

export type FetchLike = typeof fetch;

function classifyAnkiError(message: string): AppError {
  const lower = message.toLowerCase();
  if (lower.includes('duplicate')) {
    return { code: 'ANKI_DUPLICATE', message, retryable: false };
  }
  if (lower.includes('permission') || lower.includes('origin') || lower.includes('api key')) {
    return { code: 'ANKI_PERMISSION_DENIED', message, retryable: false };
  }
  if (
    lower.includes('currently being edited') ||
    lower.includes('editor') ||
    lower.includes('busy')
  ) {
    return { code: 'ANKI_EDITOR_LOCKED', message, retryable: true };
  }
  return { code: 'ANKI_UNKNOWN_ERROR', message, retryable: false };
}

export class LegacyV6AnkiTransport implements AnkiTransport {
  constructor(
    private readonly endpoint: string,
    private readonly apiKey = '',
    private readonly fetchImpl: FetchLike = (input, init) => globalThis.fetch(input, init),
  ) {}

  async invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
    const body: Record<string, unknown> = { action, version: 6 };
    if (params) body.params = params;
    if (this.apiKey.trim()) body.key = this.apiKey.trim();

    let res: Response;
    try {
      // Detach from `this` so Blink WebIDL never throws `Illegal invocation` on globalThis.fetch.
      const doFetch = this.fetchImpl;
      res = await doFetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      return {
        ok: false,
        error: {
          code: 'ANKI_UNREACHABLE',
          message: '无法连接 AnkiConnect，请确认桌面端 Anki 已打开并已安装 AnkiConnect 插件。',
          retryable: true,
          detail: err instanceof Error ? err.message : String(err),
        },
      };
    }

    if (res.status === 403) {
      return {
        ok: false,
        error: {
          code: 'ANKI_PERMISSION_DENIED',
          message: 'AnkiConnect 拒绝了当前扩展 Origin，请点击「授权并测试连接」。',
          retryable: false,
        },
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        error: {
          code: 'ANKI_UNKNOWN_ERROR',
          message: `AnkiConnect HTTP ${res.status}`,
          retryable: res.status >= 500,
        },
      };
    }

    let json: { result?: T; error?: string | null };
    try {
      json = (await res.json()) as { result?: T; error?: string | null };
    } catch {
      return {
        ok: false,
        error: {
          code: 'ANKI_UNKNOWN_ERROR',
          message: 'AnkiConnect 返回了无效 JSON。',
          retryable: false,
        },
      };
    }

    if (json.error) {
      return { ok: false, error: classifyAnkiError(String(json.error)) };
    }
    return { ok: true, data: json.result as T };
  }
}

export interface AddableCheckResult {
  addable: CompiledNote[];
  duplicates: CompiledNote[];
  rejected: { note: CompiledNote; error: AppError }[];
}

function escapeAnkiQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export class AnkiClient {
  constructor(private readonly transport: AnkiTransport) {}

  async requestPermission(): Promise<Result<{ permission: string; requireApiKey?: boolean }>> {
    const res = await this.transport.invoke<{ permission: string; requireApiKey?: boolean }>(
      'requestPermission',
    );
    if (!res.ok) return res;
    if (res.data.permission !== 'granted') {
      return {
        ok: false,
        error: {
          code: 'ANKI_PERMISSION_DENIED',
          message: '你在 Anki 弹窗中拒绝了扩展授权。',
          retryable: false,
        },
      };
    }
    return res;
  }

  async ensureDeck(deckName: string): Promise<Result<number>> {
    return this.transport.invoke<number>('createDeck', { deck: deckName });
  }

  async ensureNoteType(modelName: NoteTypeName): Promise<Result<void>> {
    const spec = ANKI_TEMPLATES[modelName];
    const namesRes = await this.transport.invoke<string[]>('modelNames');
    if (!namesRes.ok) return namesRes;

    if (!namesRes.data.includes(modelName)) {
      const createRes = await this.transport.invoke<unknown>('createModel', {
        modelName: spec.modelName,
        inOrderFields: [...spec.fields],
        css: spec.css,
        isCloze: spec.isCloze,
        cardTemplates: spec.cardTemplates.map((t) => ({
          Name: t.Name,
          Front: t.Front,
          Back: t.Back,
        })),
      });
      if (!createRes.ok) return createRes;
      return { ok: true, data: undefined };
    }

    // Never overwrite user's customized CSS; only verify required fields exist.
    const fieldsRes = await this.transport.invoke<string[]>('modelFieldNames', { modelName });
    if (!fieldsRes.ok) return fieldsRes;
    const missing = spec.fields.filter((f) => !fieldsRes.data.includes(f));
    if (missing.length > 0) {
      return {
        ok: false,
        error: {
          code: 'ANKI_MODEL_SCHEMA_MISMATCH',
          message: `现有模板 ${modelName} 缺少必需字段：${missing.join(', ')}`,
          retryable: false,
          detail: missing.join(','),
        },
      };
    }
    return { ok: true, data: undefined };
  }

  async findLemmaStatuses(
    sentencePlain: string,
    lemmas: readonly string[],
  ): Promise<Result<Record<string, AnkiDupStatus>>> {
    const unique = [...new Set(lemmas.map((l) => l.trim()).filter(Boolean))];
    const statuses: Record<string, AnkiDupStatus> = {};
    if (unique.length === 0) return { ok: true, data: statuses };

    // Use a single multi-action call across both SpeakChunk v2 and classic TSC note types.
    const actions: { action: string; params: Record<string, unknown> }[] = [];
    for (const lemma of unique) {
      const exactKey = escapeAnkiQuery(makeTargetKey(lemma, sentencePlain));
      const escapedLemma = escapeAnkiQuery(lemma);
      actions.push({
        action: 'findNotes',
        params: {
          query: `(note:"${NOTE_TYPES.TSC}" "TargetKey:${exactKey}") OR (note:"${NOTE_TYPES.SPEAK_CHUNK}" "ChunkKey:${exactKey}")`,
        },
      });
      actions.push({
        action: 'findNotes',
        params: {
          query: `(note:"${NOTE_TYPES.TSC}" "TargetDisplay:${escapedLemma}") OR (note:"${NOTE_TYPES.SPEAK_CHUNK}" "ChunkDisplay:${escapedLemma}")`,
        },
      });
    }

    const multiRes = await this.transport.invoke<unknown[]>('multi', { actions });
    if (!multiRes.ok) return multiRes;

    for (let i = 0; i < unique.length; i += 1) {
      const lemma = unique[i]!;
      const sameRaw = multiRes.data[i * 2];
      const allRaw = multiRes.data[i * 2 + 1];
      const sameIds = Array.isArray(sameRaw) ? (sameRaw as number[]) : [];
      const allIds = Array.isArray(allRaw) ? (allRaw as number[]) : [];
      const sameSet = new Set(sameIds);
      const otherExists = allIds.some((id) => !sameSet.has(id));
      statuses[lemma.toLowerCase()] = {
        sameSentenceExists: sameIds.length > 0,
        otherSentenceExists: otherExists,
      };
    }
    return { ok: true, data: statuses };
  }

  async checkAddable(
    deckName: string,
    notes: readonly CompiledNote[],
  ): Promise<Result<AddableCheckResult>> {
    if (notes.length === 0) {
      return { ok: true, data: { addable: [], duplicates: [], rejected: [] } };
    }
    const payload = notes.map((n) => ({
      deckName,
      modelName: n.modelName,
      fields: n.fields,
      tags: n.tags,
      options: { allowDuplicate: false, duplicateScope: 'deck' },
    }));
    const res = await this.transport.invoke<{ canAdd: boolean; error: string | null }[]>(
      'canAddNotesWithErrorDetail',
      { notes: payload },
    );
    if (!res.ok) return res;

    const addable: CompiledNote[] = [];
    const duplicates: CompiledNote[] = [];
    const rejected: { note: CompiledNote; error: AppError }[] = [];

    for (let i = 0; i < notes.length; i += 1) {
      const note = notes[i]!;
      const detail = res.data[i];
      if (detail?.canAdd) {
        addable.push(note);
      } else {
        const err = classifyAnkiError(detail?.error ?? 'cannot create note');
        if (err.code === 'ANKI_DUPLICATE') duplicates.push(note);
        else rejected.push({ note, error: err });
      }
    }
    return { ok: true, data: { addable, duplicates, rejected } };
  }

  async mediaExists(filename: string): Promise<Result<boolean>> {
    const res = await this.transport.invoke<string[]>('getMediaFilesNames', {
      pattern: filename,
    });
    if (!res.ok) return res;
    return { ok: true, data: res.data.includes(filename) };
  }

  async storeMediaBase64(filename: string, base64Data: string): Promise<Result<string>> {
    return this.transport.invoke<string>('storeMediaFile', {
      filename,
      data: base64Data,
      deleteExisting: false,
    });
  }

  async addNoteSingle(deckName: string, note: CompiledNote): Promise<Result<number>> {
    return this.transport.invoke<number>('addNote', {
      note: {
        deckName,
        modelName: note.modelName,
        fields: note.fields,
        tags: note.tags,
        options: { allowDuplicate: false, duplicateScope: 'deck' },
      },
    });
  }
}
