import {
  type AnkiDupStatus,
  type AppError,
  type CompiledNote,
  LIMITS,
  makeTargetKey,
  NOTE_TYPES,
  type NoteTypeName,
  type Result,
} from '../shared/contracts';
import { ANKI_TEMPLATES } from '../shared/templates';
import { fetchWithTimeout } from './http-timeout';
import { normalizeTypography } from './sentence';
import { escapeHtml } from './text-match';

export interface AnkiTransport {
  invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>>;
}

export type FetchLike = typeof fetch;

function classifyAnkiError(message: string): AppError {
  const lower = message.toLowerCase();
  if (lower.includes('duplicate')) {
    return { code: 'ANKI_DUPLICATE', message, retryable: false };
  }
  if (
    lower.includes('permission') ||
    lower.includes('valid api key') ||
    lower.includes('api key') ||
    lower.includes('origin is not') ||
    lower.includes('cors')
  ) {
    return { code: 'ANKI_PERMISSION_DENIED', message, retryable: false };
  }
  if (
    lower.includes('currently being edited') ||
    lower.includes('being edited') ||
    lower.includes('collection is not available') ||
    lower.includes('database is locked') ||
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
    private readonly timeoutMs: number = LIMITS.ANKI_TIMEOUT_MS,
  ) {}

  async invoke<T>(action: string, params?: Record<string, unknown>): Promise<Result<T>> {
    const trimmedKey = this.apiKey.trim();
    const body: Record<string, unknown> = { action, version: 6 };
    if (params) {
      // AnkiConnect checks `key` on inner `multi` actions in many versions; propagate safely.
      if (action === 'multi' && trimmedKey && Array.isArray(params.actions)) {
        body.params = {
          ...params,
          actions: params.actions.map((sub) =>
            sub && typeof sub === 'object'
              ? { ...(sub as Record<string, unknown>), key: trimmedKey }
              : sub,
          ),
        };
      } else {
        body.params = params;
      }
    }
    if (trimmedKey) body.key = trimmedKey;

    const effectiveTimeout =
      action === 'requestPermission'
        ? Math.max(this.timeoutMs, LIMITS.ANKI_PERMISSION_TIMEOUT_MS)
        : this.timeoutMs;
    // Detach from `this` so Blink WebIDL never throws `Illegal invocation` on globalThis.fetch.
    const doFetch = this.fetchImpl;
    const fetched = await fetchWithTimeout(
      doFetch,
      this.endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      effectiveTimeout,
    );
    if (!fetched.ok) {
      return {
        ok: false,
        error: {
          code: 'ANKI_UNREACHABLE',
          message: fetched.timedOut
            ? '连接 AnkiConnect 超时，请检查桌面端 Anki 是否被弹窗阻塞。'
            : '无法连接 AnkiConnect，请确认桌面端 Anki 已打开并已安装 AnkiConnect 插件。',
          retryable: true,
          detail: fetched.error instanceof Error ? fetched.error.message : String(fetched.error),
        },
      };
    }

    const { response: res, cleanup, isTimedOut, isAbortedByCaller } = fetched;
    try {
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
      } catch (err) {
        if (isTimedOut() || isAbortedByCaller()) {
          return {
            ok: false,
            error: {
              code: 'ANKI_UNREACHABLE',
              message: isTimedOut()
                ? '读取 AnkiConnect 响应超时，请检查桌面端 Anki 是否被弹窗阻塞。'
                : 'AnkiConnect 请求已取消。',
              retryable: true,
              detail: err instanceof Error ? err.message : String(err),
            },
          };
        }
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
    } finally {
      cleanup();
    }
  }
}

export interface AddableCheckResult {
  addable: CompiledNote[];
  duplicates: CompiledNote[];
  rejected: { note: CompiledNote; error: AppError }[];
}

// Fields that already contain escaped HTML, exact dedup keys, or Anki audio tags.
const RAW_ANKI_FIELDS = new Set([
  'ChunkKey',
  'TargetKey',
  'ClozeKey',
  'SourceKey',
  'EnableContextCard',
  'AudioSentence',
  'AudioContext',
  'AudioSpoken',
  'SentenceMarked',
  'ContextMarked',
  'SpokenMarked',
  'EnglishMarked',
  'ClozeText',
  'GrammarNotes',
  'GrammarDetails',
  'NuanceNotes',
  'AltAndNuance',
]);

function encodeAnkiNoteFields(fields: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = RAW_ANKI_FIELDS.has(k) ? v : escapeHtml(v);
  }
  return out;
}

export function escapeAnkiQuery(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_');
}

function unwrapMultiIds(slot: unknown): Result<number[]> {
  if (Array.isArray(slot)) return { ok: true, data: slot as number[] };
  if (slot && typeof slot === 'object') {
    const rec = slot as { result?: unknown; error?: unknown };
    if (rec.error) return { ok: false, error: classifyAnkiError(String(rec.error)) };
    if (Array.isArray(rec.result)) return { ok: true, data: rec.result as number[] };
  }
  return {
    ok: false,
    error: {
      code: 'ANKI_UNKNOWN_ERROR',
      message: 'AnkiConnect 批量查重返回异常子结果。',
      retryable: true,
    },
  };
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
    const normSentence = normalizeTypography(sentencePlain);
    const actions: { action: string; params: Record<string, unknown> }[] = [];
    for (const lemma of unique) {
      const exactKey = escapeAnkiQuery(makeTargetKey(lemma, normSentence));
      const htmlLemma = escapeHtml(lemma);
      const escapedLemma = escapeAnkiQuery(htmlLemma);
      const rawLemma = escapeAnkiQuery(lemma);
      const displayClauses =
        htmlLemma !== lemma
          ? `(note:"${NOTE_TYPES.TSC}" ("TargetDisplay:${escapedLemma}" OR "TargetDisplay:${rawLemma}")) OR (note:"${NOTE_TYPES.SPEAK_CHUNK}" ("ChunkDisplay:${escapedLemma}" OR "ChunkDisplay:${rawLemma}"))`
          : `(note:"${NOTE_TYPES.TSC}" "TargetDisplay:${escapedLemma}") OR (note:"${NOTE_TYPES.SPEAK_CHUNK}" "ChunkDisplay:${escapedLemma}")`;
      actions.push({
        action: 'findNotes',
        params: {
          query: `(note:"${NOTE_TYPES.TSC}" "TargetKey:${exactKey}") OR (note:"${NOTE_TYPES.SPEAK_CHUNK}" "ChunkKey:${exactKey}")`,
        },
      });
      actions.push({
        action: 'findNotes',
        params: {
          query: displayClauses,
        },
      });
    }

    const multiRes = await this.transport.invoke<unknown[]>('multi', { actions });
    if (!multiRes.ok) return multiRes;

    for (let i = 0; i < unique.length; i += 1) {
      const lemma = unique[i]!;
      const sameParsed = unwrapMultiIds(multiRes.data[i * 2]);
      if (!sameParsed.ok) return sameParsed;
      const allParsed = unwrapMultiIds(multiRes.data[i * 2 + 1]);
      if (!allParsed.ok) return allParsed;
      const sameIds = sameParsed.data;
      const allIds = allParsed.data;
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
      fields: encodeAnkiNoteFields(n.fields),
      tags: n.tags,
      options: {
        allowDuplicate: false,
        duplicateScope: 'deck',
        duplicateScopeOptions: { deckName, checkChildren: true },
      },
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
        fields: encodeAnkiNoteFields(note.fields),
        tags: note.tags,
        options: {
          allowDuplicate: false,
          duplicateScope: 'deck',
          duplicateScopeOptions: { deckName, checkChildren: true },
        },
      },
    });
  }
}
