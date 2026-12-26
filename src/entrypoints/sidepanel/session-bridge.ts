import {
  type CompiledPhraseEntry,
  type CompiledVocabEntry,
  compileEnStudyNotes,
  compileZhToEnNotes,
  sanitizePlainField,
} from '../../core/compiler';
import type { DiagnosticsStore } from '../../core/diagnostics';
import { normalizeTypography } from '../../core/sentence';
import { loadSettings, saveSettings } from '../../core/settings-store';
import { compileSpeakChunkEnNotes, compileSpeakChunkZhNotes } from '../../core/speak-compiler';
import {
  type AnkiDupStatus,
  type AppError,
  type CardTemplateMode,
  type CompiledNote,
  type DisplayMode,
  type EnStudyLlmPayload,
  type PendingSelection,
  type QueueItem,
  type Result,
  type RuntimeMessage,
  STORAGE_KEYS,
  type StudyMode,
  type TokenUsage,
  type WithAnkiSettings,
  type ZhToEnLlmPayload,
} from '../../shared/contracts';

export interface SpeakOptions {
  cards: Record<number, boolean>;
  zhCtx: boolean;
}

export interface SessionSnapshot {
  mode: StudyMode;
  sentence: string;
  selectedText: string;
  sourceUrl: string;
  sourceTitle: string;
  truncated: boolean;
  enPayload: EnStudyLlmPayload | null;
  zhPayload: ZhToEnLlmPayload | null;
  speakOpts?: SpeakOptions;
  usage: TokenUsage | null;
  warnings: AppError[];
}

export interface CompiledSessionBundle {
  vocabEntries: CompiledVocabEntry[];
  clozeNote: CompiledNote | null;
  primaryZhNote: CompiledNote | null;
  phraseEntries: CompiledPhraseEntry[];
  ttsSentence: string;
}

// Module-level stable defaults prevent infinite useEffect loops when <App /> is mounted without deps.
export const defaultLoadSettings = (): Promise<WithAnkiSettings> => loadSettings();
export const defaultSaveSettings = (s: WithAnkiSettings): Promise<void> => saveSettings(s);

export function defaultSendMessage<T>(msg: RuntimeMessage): Promise<Result<T>> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res?: Result<T>) => {
        if (chrome.runtime.lastError) {
          resolve({
            ok: false,
            error: {
              code: 'ANKI_UNKNOWN_ERROR',
              message: chrome.runtime.lastError.message ?? '扩展通信失败',
              retryable: true,
            },
          });
          return;
        }
        resolve(
          res ?? {
            ok: false,
            error: { code: 'ANKI_UNKNOWN_ERROR', message: '后台未返回响应', retryable: true },
          },
        );
      });
    } catch (err) {
      resolve({
        ok: false,
        error: {
          code: 'ANKI_UNKNOWN_ERROR',
          message: err instanceof Error ? err.message : '扩展上下文已失效，请刷新重试。',
          retryable: true,
        },
      });
    }
  });
}

export function persistSessionSnapshot(snap: SessionSnapshot): void {
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    void chrome.storage.session.set({ [STORAGE_KEYS.SESSION_SNAPSHOT]: snap }).catch(() => {});
  }
}

export async function readSessionSnapshot(): Promise<SessionSnapshot | undefined> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) return undefined;
  try {
    const sess = await chrome.storage.session.get(STORAGE_KEYS.SESSION_SNAPSHOT);
    return sess[STORAGE_KEYS.SESSION_SNAPSHOT] as SessionSnapshot | undefined;
  } catch {
    return undefined;
  }
}

export async function readQueueFromStorage(): Promise<QueueItem[]> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return [];
  const raw = await chrome.storage.local.get(STORAGE_KEYS.OFFLINE_QUEUE);
  const arr = raw[STORAGE_KEYS.OFFLINE_QUEUE];
  return Array.isArray(arr) ? (arr as QueueItem[]) : [];
}

export function shouldConsumePendingSelection(
  pending: PendingSelection,
  surface: DisplayMode,
  hostTabId: number | null,
): boolean {
  if (pending.targetSurface && pending.targetSurface !== surface) {
    return false;
  }
  if (surface === 'floating' && pending.tabId !== undefined) {
    // Fail closed if hostTabId could not be verified so floating windows never steal another tab's selection.
    if (hostTabId === null || pending.tabId !== hostTabId) {
      return false;
    }
  }
  return true;
}

export async function readInitialSessionStorage(): Promise<{
  pending?: PendingSelection;
  snapshot?: SessionSnapshot;
}> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) return {};
  const sess = await chrome.storage.session.get([
    STORAGE_KEYS.PENDING_SELECTION,
    STORAGE_KEYS.SESSION_SNAPSHOT,
  ]);
  return {
    pending: sess[STORAGE_KEYS.PENDING_SELECTION] as PendingSelection | undefined,
    snapshot: sess[STORAGE_KEYS.SESSION_SNAPSHOT] as SessionSnapshot | undefined,
  };
}

export function compileSessionBundle(opts: {
  mode: StudyMode;
  cardMode?: CardTemplateMode;
  sentence: string;
  enPayload: EnStudyLlmPayload | null;
  zhPayload: ZhToEnLlmPayload | null;
  sourceTitle: string;
  sourceUrl: string;
  ipaMap: Readonly<Record<string, string>>;
  speakCards?: Readonly<Record<number, boolean>>;
  zhContextCard?: boolean;
}): CompiledSessionBundle {
  const ctx = { sourceTitle: opts.sourceTitle, sourceUrl: opts.sourceUrl };
  const isSpeak = opts.cardMode !== 'classic';
  if (opts.mode === 'en_study' && opts.enPayload) {
    const res = isSpeak
      ? compileSpeakChunkEnNotes(opts.sentence, opts.enPayload, ctx, opts.ipaMap, opts.speakCards)
      : compileEnStudyNotes(opts.sentence, opts.enPayload, ctx, opts.ipaMap);
    return {
      vocabEntries: res.vocabEntries,
      clozeNote: res.clozeNote,
      primaryZhNote: null,
      phraseEntries: [],
      ttsSentence: sanitizePlainField(opts.sentence),
    };
  }
  if (opts.mode === 'zh_to_en' && opts.zhPayload) {
    const res = isSpeak
      ? compileSpeakChunkZhNotes(opts.sentence, opts.zhPayload, ctx, Boolean(opts.zhContextCard))
      : compileZhToEnNotes(opts.sentence, opts.zhPayload, ctx);
    return {
      vocabEntries: [],
      clozeNote: null,
      primaryZhNote: res.primaryNote,
      phraseEntries: res.phraseEntries,
      ttsSentence: res.primaryNote?.sentencePlainForTts ?? sanitizePlainField(opts.zhPayload.en),
    };
  }
  return {
    vocabEntries: [],
    clozeNote: null,
    primaryZhNote: null,
    phraseEntries: [],
    ttsSentence: '',
  };
}

export function vocabCheckKey(itemIndex: number): string {
  return `__en_vocab_${itemIndex}__`;
}

export function phraseCheckKey(phraseIndex: number): string {
  return `__zh_phrase_${phraseIndex}__`;
}

export const CLOZE_CHECK_KEY = '__en_cloze__';
export const ZH_PRIMARY_CHECK_KEY = '__zh_primary__';

export function buildInitialCheckedIds(
  bundle: CompiledSessionBundle,
  mode: StudyMode,
): Record<string, boolean> {
  if (mode === 'zh_to_en') {
    const next: Record<string, boolean> = { [ZH_PRIMARY_CHECK_KEY]: true };
    for (const p of bundle.phraseEntries) next[phraseCheckKey(p.phraseIndex)] = false;
    return next;
  }
  const next: Record<string, boolean> = {};
  for (const v of bundle.vocabEntries) next[vocabCheckKey(v.itemIndex)] = true;
  if (bundle.clozeNote) next[CLOZE_CHECK_KEY] = true;
  return next;
}

export function uncheckDuplicateVocab(
  prev: Readonly<Record<string, boolean>>,
  vocabEntries: readonly CompiledVocabEntry[],
  dupStatuses: Readonly<Record<string, AnkiDupStatus>>,
): Record<string, boolean> {
  const updated = { ...prev };
  for (const entry of vocabEntries) {
    const st = dupStatuses[entry.note.label.toLowerCase()];
    if (st?.sameSentenceExists || st?.otherSentenceExists) {
      updated[vocabCheckKey(entry.itemIndex)] = false;
    }
  }
  return updated;
}

export function runEnPostEnrichment(opts: {
  sentence: string;
  vocabEntries: readonly CompiledVocabEntry[];
  enableDictIpa: boolean;
  signal: AbortSignal;
  sendMsg: <T>(msg: RuntimeMessage) => Promise<Result<T>>;
  onDupStatuses: (statuses: Record<string, AnkiDupStatus>) => void;
  onIpaMap: (ipa: Record<string, string>) => void;
}): void {
  const cleanSentence = normalizeTypography(opts.sentence);
  const lemmas = opts.vocabEntries.map((v) => v.note.label);
  void opts
    .sendMsg<Record<string, AnkiDupStatus>>({
      type: 'ANKI_CHECK_LEMMAS',
      payload: { sentence: cleanSentence, lemmas },
    })
    .then((dupRes) => {
      if (!opts.signal.aborted && dupRes.ok && dupRes.data && typeof dupRes.data === 'object') {
        opts.onDupStatuses(dupRes.data);
      }
    });

  if (opts.enableDictIpa) {
    void opts
      .sendMsg<Record<string, string>>({
        type: 'DICT_LOOKUP_IPA',
        payload: { words: lemmas },
      })
      .then((ipaRes) => {
        if (!opts.signal.aborted && ipaRes.ok && ipaRes.data && typeof ipaRes.data === 'object') {
          opts.onIpaMap(ipaRes.data);
        }
      });
  }
}

export function selectCheckedNotes(
  bundle: CompiledSessionBundle,
  checkedIds: Readonly<Record<string, boolean>>,
): CompiledNote[] {
  const selected: CompiledNote[] = [];
  for (const v of bundle.vocabEntries) {
    if (checkedIds[vocabCheckKey(v.itemIndex)]) selected.push(v.note);
  }
  if (bundle.clozeNote && checkedIds[CLOZE_CHECK_KEY]) {
    selected.push(bundle.clozeNote);
  }
  if (bundle.primaryZhNote && checkedIds[ZH_PRIMARY_CHECK_KEY]) {
    selected.push(bundle.primaryZhNote);
  }
  for (const p of bundle.phraseEntries) {
    if (checkedIds[phraseCheckKey(p.phraseIndex)]) selected.push(p.note);
  }
  return selected;
}

export function recordAnalyzeDiagnostic(
  diagnostics: DiagnosticsStore,
  opts: {
    mode: StudyMode;
    startedAt: number;
    apiKey: string;
    ok: boolean;
    errorCode?: AppError['code'];
    usage?: TokenUsage;
    repaired?: boolean;
  },
): void {
  void diagnostics.record(
    {
      ts: Date.now(),
      scope: 'llm',
      action: `analyze_${opts.mode}`,
      ok: opts.ok,
      durationMs: Date.now() - opts.startedAt,
      ...(opts.errorCode ? { errorCode: opts.errorCode } : {}),
      ...(opts.usage ? { usage: opts.usage } : {}),
      ...(opts.repaired !== undefined ? { meta: { repaired: opts.repaired } } : {}),
    },
    [opts.apiKey],
  );
}

export async function clearPendingSelection(expectedRequestId?: number): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) return;
  try {
    if (expectedRequestId !== undefined) {
      const current = await chrome.storage.session.get(STORAGE_KEYS.PENDING_SELECTION);
      const stored = current[STORAGE_KEYS.PENDING_SELECTION] as PendingSelection | undefined;
      if (!stored || stored.requestId !== expectedRequestId) return;
    }
    await chrome.storage.session.remove(STORAGE_KEYS.PENDING_SELECTION);
  } catch {
    // ignore storage errors on best-effort cleanup
  }
}

export function subscribeSessionStorage(handlers: {
  onPending: (pending: PendingSelection) => void;
  onQueue: (items: QueueItem[]) => void;
  onSettingsChanged: () => void;
  onDockHandoff: () => void;
}): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return () => {};
  const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
    if (areaName === 'session') {
      const pendingChange = changes[STORAGE_KEYS.PENDING_SELECTION];
      if (pendingChange?.newValue) {
        handlers.onPending(pendingChange.newValue as PendingSelection);
      }
      if (changes[STORAGE_KEYS.SESSION_KEYS]) {
        handlers.onSettingsChanged();
      }
      if (changes[STORAGE_KEYS.DOCK_HANDOFF]?.newValue) {
        handlers.onDockHandoff();
      }
    }
    if (areaName === 'local') {
      const queueChange = changes[STORAGE_KEYS.OFFLINE_QUEUE];
      if (queueChange) {
        const next = queueChange.newValue;
        handlers.onQueue(Array.isArray(next) ? (next as QueueItem[]) : []);
      }
      if (changes[STORAGE_KEYS.SETTINGS]) {
        handlers.onSettingsChanged();
      }
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => {
    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.removeListener(listener);
    }
  };
}
