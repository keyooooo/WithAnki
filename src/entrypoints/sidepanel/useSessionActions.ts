import type { RefObject } from 'preact';
import { useCallback, useRef, useState } from 'preact/hooks';
import type { DiagnosticsStore } from '../../core/diagnostics';
import type { askFollowup } from '../../core/llm-client';
import type {
  AppError,
  CompiledNote,
  EnStudyLlmPayload,
  FollowupTurn,
  ImportBatchSummary,
  Result,
  RuntimeMessage,
  StudyMode,
  StudySessionStatus,
  TokenUsage,
  WithAnkiSettings,
  ZhToEnLlmPayload,
} from '../../shared/contracts';
import type { SessionSnapshot } from './session-bridge';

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
  syncSnapshot: (overrides: Partial<SessionSnapshot>) => void;
  setStatus: (s: StudySessionStatus) => void;
  setError: (e: AppError | null) => void;
  setEnPayload: (fn: (prev: EnStudyLlmPayload | null) => EnStudyLlmPayload | null) => void;
  setZhPayload: (fn: (prev: ZhToEnLlmPayload | null) => ZhToEnLlmPayload | null) => void;
  setCheckedIds: (fn: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  setSpeakOpts: (
    fn: (prev: { cards: Record<number, boolean>; zhCtx: boolean }) => {
      cards: Record<number, boolean>;
      zhCtx: boolean;
    },
  ) => void;
  setUsage: (fn: (prev: TokenUsage | null) => TokenUsage | null) => void;
}

export function useSessionActions(params: SessionActionsParams) {
  const [importSummary, setImportSummary] = useState<ImportBatchSummary | null>(null);
  const [followups, setFollowups] = useState<FollowupTurn[]>([]);
  const [followupBusy, setFollowupBusy] = useState(false);
  const followupAbortRef = useRef<AbortController | null>(null);

  const resetInteractionState = useCallback(() => {
    followupAbortRef.current?.abort();
    setImportSummary(null);
    setFollowups([]);
    setFollowupBusy(false);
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
        const next: EnStudyLlmPayload = {
          ...prev,
          items: prev.items.map((it, i) => (i === index ? { ...it, m: nextMeaning } : it)),
        };
        params.syncSnapshot({ enPayload: next });
        return next;
      });
    },
    [params.setEnPayload, params.syncSnapshot],
  );

  const updateZhEnglish = useCallback(
    (nextEn: string) => {
      setImportSummary(null);
      params.setZhPayload((prev) => {
        if (!prev) return prev;
        const next = { ...prev, en: nextEn };
        params.syncSnapshot({ zhPayload: next });
        return next;
      });
    },
    [params.setZhPayload, params.syncSnapshot],
  );

  const swapZhWithAlt = useCallback(() => {
    setImportSummary(null);
    params.setZhPayload((prev) => {
      if (!prev?.alt?.trim()) return prev;
      const next = { ...prev, en: prev.alt.trim(), alt: prev.en };
      params.syncSnapshot({ zhPayload: next });
      return next;
    });
  }, [params.setZhPayload, params.syncSnapshot]);

  const submitImport = useCallback(async () => {
    if (params.selectedNotes.length === 0) return;
    const gen = params.sessionGenRef.current;
    params.setStatus('importing');
    params.setError(null);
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
      params.setError(res.error);
      return;
    }
    setImportSummary(res.data);
    params.setStatus('completed');
    await params.refreshQueue();
  }, [
    params.refreshQueue,
    params.selectedNotes,
    params.sendMsg,
    params.sessionGenRef,
    params.setError,
    params.setStatus,
    params.settingsRef,
    params.ttsSentence,
  ]);

  const sendFollowup = useCallback(
    async (question: string) => {
      if (!question.trim() || followupBusy) return;
      followupAbortRef.current?.abort();
      const ctrl = new AbortController();
      followupAbortRef.current = ctrl;
      const gen = params.sessionGenRef.current;
      const startedAt = Date.now();
      setFollowupBusy(true);

      const summary =
        params.mode === 'en_study'
          ? `${params.enPayload?.tr ?? ''} | ${params.enPayload?.gr ?? ''}`
          : `${params.zhPayload?.en ?? ''} | ${params.zhPayload?.nu ?? ''}`;
      const res = await params.followupFn({
        sentence: params.sentence,
        mode: params.mode,
        summary,
        history: followups,
        question: question.trim(),
        settings: params.settingsRef.current,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted || gen !== params.sessionGenRef.current) return;
      setFollowupBusy(false);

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
        setFollowups((prev) => [
          ...prev,
          { role: 'user', content: question.trim() },
          { role: 'assistant', content: res.data.answer },
        ]);
        params.setUsage((prev) =>
          prev
            ? {
                promptTokens: prev.promptTokens + res.data.usage.promptTokens,
                completionTokens: prev.completionTokens + res.data.usage.completionTokens,
                totalTokens: prev.totalTokens + res.data.usage.totalTokens,
              }
            : res.data.usage,
        );
      } else {
        params.setError(res.error);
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
      params.setError,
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
