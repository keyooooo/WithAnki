import { useCallback, useMemo, useRef, useState } from 'preact/hooks';
import { DiagnosticsStore } from '../../core/diagnostics';
import { analyzeSentence, askFollowup } from '../../core/llm-client';
import { clampSelectionLength, detectStudyMode } from '../../core/sentence';
import {
  type AnkiDupStatus,
  type AppError,
  DEFAULT_SETTINGS,
  type DisplayMode,
  type EnStudyLlmPayload,
  type QueueItem,
  type Result,
  type RuntimeMessage,
  type StudyMode,
  type StudySessionStatus,
  type TokenUsage,
  type WithAnkiSettings,
  type ZhToEnLlmPayload,
} from '../../shared/contracts';
import {
  buildInitialCheckedIds,
  compileSessionBundle,
  defaultLoadSettings,
  defaultSaveSettings,
  defaultSendMessage,
  persistSessionSnapshot,
  readQueueFromStorage,
  recordAnalyzeDiagnostic,
  runEnPostEnrichment,
  type SessionSnapshot,
  type SpeakOptions,
  selectCheckedNotes,
  uncheckDuplicateVocab,
} from './session-bridge';
import { type ErrorOrigin, useSessionActions } from './useSessionActions';
import { useDebouncedSnapshotPersistence, useSessionLifecycle } from './useSessionLifecycle';

export interface StudySessionDeps {
  sendMessage?: <T>(msg: RuntimeMessage) => Promise<Result<T>>;
  analyzeFn?: typeof analyzeSentence;
  followupFn?: typeof askFollowup;
  loadSettingsFn?: () => Promise<WithAnkiSettings>;
  saveSettingsFn?: (s: WithAnkiSettings) => Promise<void>;
}

const diagnostics = new DiagnosticsStore();
const EMPTY_SPEAK_OPTS: SpeakOptions = { cards: {}, zhCtx: false };

export function useStudySession(deps: StudySessionDeps = {}, surface: DisplayMode = 'sidepanel') {
  const sendMsg = deps.sendMessage ?? defaultSendMessage;
  const analyzeFn = deps.analyzeFn ?? analyzeSentence;
  const followupFn = deps.followupFn ?? askFollowup;
  const loadSettingsFn = deps.loadSettingsFn ?? defaultLoadSettings;
  const saveSettingsFn = deps.saveSettingsFn ?? defaultSaveSettings;

  const [settings, setSettings] = useState<WithAnkiSettings>(DEFAULT_SETTINGS);
  const [status, setStatus] = useState<StudySessionStatus>('idle');
  const [mode, setModeState] = useState<StudyMode>('en_study');
  const [sentence, setSentence] = useState('');
  const [selectedText, setSelectedText] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceTitle, setSourceTitle] = useState('');
  const [truncated, setTruncated] = useState(false);

  const [enPayload, setEnPayload] = useState<EnStudyLlmPayload | null>(null);
  const [zhPayload, setZhPayload] = useState<ZhToEnLlmPayload | null>(null);
  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>({});
  const [speakOpts, setSpeakOpts] = useState<SpeakOptions>(EMPTY_SPEAK_OPTS);
  const [dupStatuses, setDupStatuses] = useState<Record<string, AnkiDupStatus>>({});
  const [ipaMap, setIpaMap] = useState<Record<string, string>>({});
  const [usage, setUsage] = useState<TokenUsage | null>(null);
  const [warnings, setWarnings] = useState<AppError[]>([]);
  const [error, setErrorState] = useState<AppError | null>(null);
  const [errorOrigin, setErrorOrigin] = useState<ErrorOrigin>('analyze');
  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);
  const [analysisGen, setAnalysisGen] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const sessionGenRef = useRef<number>(0);
  const settingsRef = useRef<WithAnkiSettings>(DEFAULT_SETTINGS);
  const settingsReadyRef = useRef<Promise<WithAnkiSettings> | null>(null);
  settingsRef.current = settings;

  const setSessionError = useCallback((err: AppError | null, origin: ErrorOrigin = 'analyze') => {
    setErrorState(err);
    if (err) setErrorOrigin(origin);
  }, []);

  const refreshQueue = useCallback(async () => {
    setQueueItems(await readQueueFromStorage());
  }, []);

  const compiledBundle = useMemo(
    () =>
      compileSessionBundle({
        mode,
        cardMode: settings.cardMode,
        sentence,
        enPayload,
        zhPayload,
        sourceTitle,
        sourceUrl,
        ipaMap,
        speakCards: speakOpts.cards,
        zhContextCard: speakOpts.zhCtx,
      }),
    [
      mode,
      settings.cardMode,
      sentence,
      enPayload,
      zhPayload,
      sourceTitle,
      sourceUrl,
      ipaMap,
      speakOpts,
    ],
  );

  const selectedNotes = useMemo(
    () => selectCheckedNotes(compiledBundle, checkedIds),
    [compiledBundle, checkedIds],
  );

  const actions = useSessionActions({
    mode,
    sentence,
    enPayload,
    zhPayload,
    selectedNotes,
    ttsSentence: compiledBundle.ttsSentence,
    settingsRef,
    sessionGenRef,
    sendMsg,
    followupFn,
    diagnostics,
    refreshQueue,
    setStatus,
    setSessionError,
    setEnPayload,
    setZhPayload,
    setCheckedIds,
    setSpeakOpts,
    setUsage,
  });

  // Persist only mode-matched snapshots; flush immediately on pagehide/unmount for Dock handoff.
  const activeSnapshot = useMemo<SessionSnapshot | null>(() => {
    const modeMatchesPayload =
      (mode === 'en_study' && Boolean(enPayload)) || (mode === 'zh_to_en' && Boolean(zhPayload));
    if (!sentence || !modeMatchesPayload) return null;
    return {
      mode,
      sentence,
      selectedText,
      sourceUrl,
      sourceTitle,
      truncated,
      enPayload,
      zhPayload,
      speakOpts,
      usage,
      warnings,
    };
  }, [
    mode,
    sentence,
    selectedText,
    sourceUrl,
    sourceTitle,
    truncated,
    enPayload,
    zhPayload,
    speakOpts,
    usage,
    warnings,
  ]);
  useDebouncedSnapshotPersistence(activeSnapshot);

  const restoreSnapshot = useCallback(
    (snapshot: SessionSnapshot, activeSettings: WithAnkiSettings) => {
      abortRef.current?.abort();
      actions.resetInteractionState();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      sessionGenRef.current += 1;

      const restoredSpeak = snapshot.speakOpts ?? EMPTY_SPEAK_OPTS;
      setModeState(snapshot.mode);
      setSentence(snapshot.sentence);
      setSelectedText(snapshot.selectedText);
      setSourceUrl(snapshot.sourceUrl);
      setSourceTitle(snapshot.sourceTitle);
      setTruncated(snapshot.truncated);
      setEnPayload(snapshot.enPayload);
      setZhPayload(snapshot.zhPayload);
      setSpeakOpts(restoredSpeak);
      setDupStatuses({});
      setIpaMap({});
      setUsage(snapshot.usage);
      setWarnings(snapshot.warnings ?? []);
      setSessionError(null);
      setAnalysisGen((g) => g + 1);

      const restored = compileSessionBundle({
        mode: snapshot.mode,
        cardMode: activeSettings.cardMode,
        sentence: snapshot.sentence,
        enPayload: snapshot.enPayload,
        zhPayload: snapshot.zhPayload,
        sourceTitle: snapshot.sourceTitle,
        sourceUrl: snapshot.sourceUrl,
        ipaMap: {},
        speakCards: restoredSpeak.cards,
        zhContextCard: restoredSpeak.zhCtx,
      });
      setCheckedIds(buildInitialCheckedIds(restored, snapshot.mode));
      setStatus('ready');

      if (snapshot.mode === 'en_study' && snapshot.enPayload) {
        runEnPostEnrichment({
          sentence: snapshot.sentence,
          vocabEntries: restored.vocabEntries,
          enableDictIpa: activeSettings.enableDictIpa,
          signal: ctrl.signal,
          sendMsg,
          onDupStatuses: (statuses) => {
            setDupStatuses(statuses);
            setCheckedIds((prev) => uncheckDuplicateVocab(prev, restored.vocabEntries, statuses));
          },
          onIpaMap: setIpaMap,
        });
      }
    },
    [actions.resetInteractionState, sendMsg, setSessionError],
  );

  const runAnalysis = useCallback(
    async (input: {
      sentence: string;
      selectedText?: string;
      mode: StudyMode;
      sourceUrl?: string;
      sourceTitle?: string;
      truncated?: boolean;
      overrideSettings?: WithAnkiSettings;
    }) => {
      const clamped = clampSelectionLength(input.sentence, input.selectedText ?? input.sentence);
      if (!clamped.text) {
        setStatus('error');
        setSessionError(
          {
            code: 'SELECTION_EMPTY',
            message: '请先选中或输入一段文本。',
            retryable: false,
          },
          'analyze',
        );
        return;
      }

      abortRef.current?.abort();
      actions.resetInteractionState();
      const controller = new AbortController();
      abortRef.current = controller;
      sessionGenRef.current += 1;

      const activeSettings =
        input.overrideSettings ??
        (settingsReadyRef.current ? await settingsReadyRef.current : settingsRef.current);
      if (controller.signal.aborted) return;

      const startedAt = Date.now();
      const nextUrl = input.sourceUrl ?? '';
      const nextTitle = input.sourceTitle ?? '';
      const nextTrunc = Boolean(input.truncated || clamped.truncated);

      setModeState(input.mode);
      setSentence(clamped.text);
      setSelectedText(input.selectedText ?? clamped.text.slice(0, 120));
      setSourceUrl(nextUrl);
      setSourceTitle(nextTitle);
      setTruncated(nextTrunc);
      setEnPayload(null);
      setZhPayload(null);
      setSpeakOpts(EMPTY_SPEAK_OPTS);
      setDupStatuses({});
      setIpaMap({});
      setWarnings([]);
      setSessionError(null);
      setStatus('analyzing');
      setAnalysisGen((g) => g + 1);

      const onRepairStart = () => {
        if (!controller.signal.aborted) setStatus('repairing');
      };
      const baseAnalyzeOpts = {
        text: clamped.text,
        selectedText: input.selectedText,
        settings: activeSettings,
        signal: controller.signal,
        onRepairStart,
      };
      const res =
        input.mode === 'en_study'
          ? await analyzeFn({ mode: 'en_study', ...baseAnalyzeOpts })
          : await analyzeFn({ mode: 'zh_to_en', ...baseAnalyzeOpts });

      if (controller.signal.aborted) return;

      if (!res.ok) {
        setStatus('error');
        setSessionError(res.error, 'analyze');
        recordAnalyzeDiagnostic(diagnostics, {
          mode: input.mode,
          startedAt,
          apiKey: activeSettings.apiKey,
          ok: false,
          errorCode: res.error.code,
        });
        return;
      }

      setUsage(res.data.usage);
      setWarnings(res.data.warnings);
      recordAnalyzeDiagnostic(diagnostics, {
        mode: input.mode,
        startedAt,
        apiKey: activeSettings.apiKey,
        ok: true,
        usage: res.data.usage,
        repaired: res.data.repaired,
      });

      const nextEn = input.mode === 'en_study' ? (res.data.payload as EnStudyLlmPayload) : null;
      const nextZh = input.mode === 'zh_to_en' ? (res.data.payload as ZhToEnLlmPayload) : null;
      setEnPayload(nextEn);
      setZhPayload(nextZh);

      const initialBundle = compileSessionBundle({
        mode: input.mode,
        cardMode: activeSettings.cardMode,
        sentence: clamped.text,
        enPayload: nextEn,
        zhPayload: nextZh,
        sourceTitle: nextTitle,
        sourceUrl: nextUrl,
        ipaMap: {},
      });
      setCheckedIds(buildInitialCheckedIds(initialBundle, input.mode));
      setStatus('ready');
      persistSessionSnapshot({
        mode: input.mode,
        sentence: clamped.text,
        selectedText: input.selectedText ?? '',
        sourceUrl: nextUrl,
        sourceTitle: nextTitle,
        truncated: nextTrunc,
        enPayload: nextEn,
        zhPayload: nextZh,
        speakOpts: EMPTY_SPEAK_OPTS,
        usage: res.data.usage,
        warnings: res.data.warnings,
      });

      if (nextEn) {
        runEnPostEnrichment({
          sentence: clamped.text,
          vocabEntries: initialBundle.vocabEntries,
          enableDictIpa: activeSettings.enableDictIpa,
          signal: controller.signal,
          sendMsg,
          onDupStatuses: (statuses) => {
            setDupStatuses(statuses);
            setCheckedIds((prev) =>
              uncheckDuplicateVocab(prev, initialBundle.vocabEntries, statuses),
            );
          },
          onIpaMap: setIpaMap,
        });
      }
    },
    [actions.resetInteractionState, analyzeFn, sendMsg, setSessionError],
  );

  useSessionLifecycle({
    surface,
    loadSettingsFn,
    sendMsg,
    refreshQueue,
    setSettings,
    setQueueItems,
    settingsRef,
    settingsReadyRef,
    sessionGenRef,
    abortRef,
    cancelFollowup: actions.cancelFollowup,
    restoreSnapshot,
    runAnalysis,
  });

  const setMode = useCallback(
    (nextMode: StudyMode) => {
      abortRef.current?.abort();
      actions.cancelFollowup();
      sessionGenRef.current += 1;
      setModeState(nextMode);
      setSessionError(null);
      actions.setImportSummary(null);
      const targetHasPayload =
        (nextMode === 'en_study' && Boolean(enPayload)) ||
        (nextMode === 'zh_to_en' && Boolean(zhPayload));
      setStatus((prev) =>
        prev === 'analyzing' || prev === 'repairing' || prev === 'importing' || prev === 'error'
          ? targetHasPayload
            ? 'ready'
            : 'idle'
          : prev,
      );
    },
    [actions.cancelFollowup, actions.setImportSummary, enPayload, setSessionError, zhPayload],
  );

  const persistSettings = useCallback(
    async (next: WithAnkiSettings) => {
      const cardModeChanged = next.cardMode !== settingsRef.current.cardMode;
      setSettings(next);
      settingsRef.current = next;
      settingsReadyRef.current = Promise.resolve(next);
      if (cardModeChanged) {
        actions.setImportSummary(null);
        setAnalysisGen((g) => g + 1);
      }
      await saveSettingsFn(next);
    },
    [actions.setImportSummary, saveSettingsFn],
  );

  const analyzeManualInput = useCallback(
    (rawText: string, explicitMode?: StudyMode) => {
      void runAnalysis({
        sentence: rawText,
        selectedText: rawText,
        mode: explicitMode ?? detectStudyMode(rawText),
      });
    },
    [runAnalysis],
  );

  return {
    settings,
    persistSettings,
    status,
    mode,
    setMode,
    sentence,
    truncated,
    enPayload,
    zhPayload,
    checkedIds,
    speakOpts,
    dupStatuses,
    usage,
    warnings,
    error,
    errorOrigin,
    analysisGen,
    importSummary: actions.importSummary,
    followups: actions.followups,
    followupBusy: actions.followupBusy,
    followupError: actions.followupError,
    queueItems,
    compiledBundle,
    selectedNotes,
    toggleNote: actions.toggleNote,
    setNotesChecked: actions.setNotesChecked,
    toggleSpeakCard: actions.toggleSpeakCard,
    toggleZhContextCard: actions.toggleZhContextCard,
    updateEnItemMeaning: actions.updateEnItemMeaning,
    updateZhEnglish: actions.updateZhEnglish,
    swapZhWithAlt: actions.swapZhWithAlt,
    submitImport: actions.submitImport,
    sendFollowup: actions.sendFollowup,
    analyzeManualInput,
    retryAnalysis: () => void runAnalysis({ sentence, selectedText, mode, sourceUrl, sourceTitle }),
    sendMsg,
    diagnostics,
  };
}
