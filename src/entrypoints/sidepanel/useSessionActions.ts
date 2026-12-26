import type { RefObject } from 'preact';
import { useCallback, useRef, useState } from 'preact/hooks';
import type { DiagnosticsStore } from '../../core/diagnostics';
import type { askFollowup } from '../../core/llm-client';
import {
  type AppError,
  type CompiledNote,
  type EnStudyLlmPayload,
  type FollowupTurn,
  type ImportBatchSummary,
  LIMITS,
  type Result,
  type RuntimeMessage,
  type StudyMode,
  type StudySessionStatus,
  type TokenUsage,
  type WithAnkiSettings,
  type ZhToEnLlmPayload,
} from '../../shared/contracts';
import type { SpeakOptions } from './session-bridge';

export type ErrorOrigin = 'analyze' | 'import';

interface SessionActionsParams {
  mode: StudyMode;
  sentence: string;
  enPayload: EnStudyLlmPayload | null;
  zhPayload: ZhToEnLlmPayload | null;
  selectedNotes: CompiledNote[];
  ttsSentence: string;
  settingsRef: RefObject<WithAnkiSettings>;
  sessionGenRef: RefObject<number>;
  sendMsg: <T>(msg: RuntimeMessage) => Promise<Result<T>>;
  followupFn: typeof askFollowup;
  diagnostics: DiagnosticsStore;
  refreshQueue: () => Promise<void>;
  setStatus: (s: StudySessionStatus) => void;
  setSessionError: (e: AppError | null, origin?: ErrorOrigin) => void;
  setEnPayload: (fn: (prev: EnStudyLlmPayload | null) => EnStudyLlmPayload | null) => void;
  setZhPayload: (fn: (prev: ZhToEnLlmPayload | null) => ZhToEnLlmPayload | null) => void;
  setCheckedIds: (fn: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  setSpeakOpts: (fn: (prev: SpeakOptions) => SpeakOptions) => void;
  setUsage: (fn: (prev: TokenUsage | null) => TokenUsage | null) => void;
}

export function useSessionActions(params: SessionActionsParams) {
  const [importSummary, setImportSummary] = useState<ImportBatchSummary | null>(null);
  const [followups, setFollowups] = useState<FollowupTurn[]>([]);
  const [followupBusy, setFollowupBusy] = useState(false);
  const [followupError, setFollowupError] = useState<AppError | null>(null);
  const followupAbortRef = useRef<AbortController | null>(null);
  const importingRef = useRef(false);

  const resetInteractionState = useCallback(() => {
    followupAbortRef.current?.abort();
    setImportSummary(null);
    setFollowups([]);
    setFollowupBusy(false);
    setFollowupError(null);
  }, []);

  const cancelFollowup = useCallback(() => {
    followupAbortRef.current?.abort();
    setFollowupBusy(false);
  }, []);

  const toggleSpeakCard = useCallback(
    (itemIndex: number, fallbackCurrent: boolean) => {
      setImportSummary(null);
      params.setSpeakOpts((prev) => ({
        ...prev,
        cards: { ...prev.cards, [itemIndex]: !(prev.cards[itemIndex] ?? fallbackCurrent) },
      }));
    },
    [params.setSpeakOpts],
  );

  const toggleZhContextCard = useCallback(() => {
    setImportSummary(null);
    params.setSpeakOpts((prev) => ({ ...prev, zhCtx: !prev.zhCtx }));
  }, [params.setSpeakOpts]);

  const toggleNote = useCallback(
    (checkKey: string) => {
      setImportSummary(null);
      params.setCheckedIds((prev) => ({ ...prev, [checkKey]: !prev[checkKey] }));
    },
    [params.setCheckedIds],
  );

  const setNotesChecked = useCallback(
    (keys: readonly string[], checked: boolean) => {
      setImportSummary(null);
      params.setCheckedIds((prev) => {
        const next = { ...prev };
        for (const k of keys) next[k] = checked;
        return next;
      });
    },
    [params.setCheckedIds],
  );

  const updateEnItemMeaning = useCallback(
    (index: number, nextMeaning: string) => {
      setImportSummary(null);
      params.setEnPayload((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          items: prev.items.map((it, i) => (i === index ? { ...it, m: nextMeaning } : it)),
        };
      });
    },
    [params.setEnPayload],
  );

  const updateZhEnglish = useCallback(
    (nextEn: string) => {
      setImportSummary(null);
      params.setZhPayload((prev) => (prev ? { ...prev, en: nextEn } : prev));
    },
    [params.setZhPayload],
  );

  const swapZhWithAlt = useCallback(() => {
    setImportSummary(null);
    params.setZhPayload((prev) =>
      prev?.alt?.trim() ? { ...prev, en: prev.alt.trim(), alt: prev.en } : prev,
    );
  }, [params.setZhPayload]);

  const submitImport = useCallback(async () => {
    if (params.selectedNotes.length === 0 || importingRef.current) return;
    importingRef.current = true;
    const gen = params.sessionGenRef.current;
    params.setStatus('importing');
    params.setSessionError(null);
    try {
      const res = await params.sendMsg<ImportBatchSummary>({
        type: 'IMPORT_BATCH',
        payload: {
          deckName: params.settingsRef.current.deckName,
          notes: params.selectedNotes,
          sentencePlainForTts: params.ttsSentence,
        },
      });
      if (gen !== params.sessionGenRef.current) return;
      if (!res.ok) {
        params.setStatus('error');
        params.setSessionError(res.error, 'import');
        return;
      }
      setImportSummary(res.data);
      params.setStatus('completed');
      await params.refreshQueue();
    } finally {
      importingRef.current = false;
    }
  }, [
    params.refreshQueue,
    params.selectedNotes,
    params.sendMsg,
    params.sessionGenRef,
    params.setSessionError,
    params.setStatus,
    params.settingsRef,
    params.ttsSentence,
  ]);

  const sendFollowup = useCallback(
    async (question: string): Promise<boolean> => {
      const trimmed = question.trim();
      if (!trimmed || followupBusy) return false;
      followupAbortRef.current?.abort();
      const ctrl = new AbortController();
      followupAbortRef.current = ctrl;
      const gen = params.sessionGenRef.current;
      const startedAt = Date.now();
      setFollowupBusy(true);
      setFollowupError(null);

      try {
        const summary =
          params.mode === 'en_study'
            ? `${params.enPayload?.tr ?? ''} | ${params.enPayload?.gr ?? ''}`
            : `${params.zhPayload?.en ?? ''} | ${params.zhPayload?.nu ?? ''}`;
        const res = await params.followupFn({
          sentence: params.sentence,
          mode: params.mode,
          summary,
          history: followups,
          question: trimmed,
          settings: params.settingsRef.current,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted || gen !== params.sessionGenRef.current) return false;

        void params.diagnostics.record(
          {
            ts: Date.now(),
            scope: 'llm',
            action: 'followup',
            ok: res.ok,
            durationMs: Date.now() - startedAt,
            errorCode: res.ok ? undefined : res.error.code,
            usage: res.ok ? res.data.usage : undefined,
          },
          [params.settingsRef.current.apiKey],
        );

        if (res.ok) {
          setFollowups((prev) =>
            [
              ...prev,
              { role: 'user' as const, content: trimmed },
              { role: 'assistant' as const, content: res.data.answer },
            ].slice(-LIMITS.MAX_FOLLOWUP_TURNS * 2),
          );
          params.setUsage((prev) =>
            prev
              ? {
                  promptTokens: prev.promptTokens + res.data.usage.promptTokens,
                  completionTokens: prev.completionTokens + res.data.usage.completionTokens,
                  totalTokens: prev.totalTokens + res.data.usage.totalTokens,
                }
              : res.data.usage,
          );
          return true;
        }
        setFollowupError(res.error);
        return false;
      } catch (err) {
        if (!ctrl.signal.aborted && gen === params.sessionGenRef.current) {
          setFollowupError({
            code: 'LLM_NETWORK_ERROR',
            message: err instanceof Error ? err.message : '追问请求失败，请稍后重试。',
            retryable: true,
          });
        }
        return false;
      } finally {
        if (!ctrl.signal.aborted && gen === params.sessionGenRef.current) {
          setFollowupBusy(false);
        }
      }
    },
    [
      followupBusy,
      followups,
      params.diagnostics,
      params.enPayload,
      params.followupFn,
      params.mode,
      params.sentence,
      params.sessionGenRef,
      params.setUsage,
      params.settingsRef,
      params.zhPayload,
    ],
  );

  return {
    importSummary,
    setImportSummary,
    followups,
    followupBusy,
    followupError,
    resetInteractionState,
    cancelFollowup,
    toggleNote,
    setNotesChecked,
    toggleSpeakCard,
    toggleZhContextCard,
    updateEnItemMeaning,
    updateZhEnglish,
    swapZhWithAlt,
    submitImport,
    sendFollowup,
  };
}
