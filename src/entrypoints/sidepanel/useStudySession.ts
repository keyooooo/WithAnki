import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { sanitizePlainField } from '../../core/compiler';
import { DiagnosticsStore } from '../../core/diagnostics';
import { analyzeSentence, askFollowup } from '../../core/llm-client';
import { clampSelectionLength, detectStudyMode } from '../../core/sentence';
import {
  type AnkiDupStatus,
  type AppError,
  DEFAULT_SETTINGS,
  type EnStudyLlmPayload,
  type PendingSelection,
  type QueueItem,
  type Result,
  type RuntimeMessage,
  STORAGE_KEYS,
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
  readInitialSessionStorage,
  readQueueFromStorage,
  type SessionSnapshot,
  selectCheckedNotes,
  vocabCheckKey,
} from './session-bridge';
import { useSessionActions } from './useSessionActions';

export interface StudySessionDeps {
  sendMessage?: <T>(msg: RuntimeMessage) => Promise<Result<T>>;
  analyzeFn?: typeof analyzeSentence;
  followupFn?: typeof askFollowup;
  loadSettingsFn?: () => Promise<WithAnkiSettings>;
  saveSettingsFn?: (s: WithAnkiSettings) => Promise<void>;
}

const diagnostics = new DiagnosticsStore();

export function useStudySession(deps: StudySessionDeps = {}) {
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
  const [dupStatuses, setDupStatuses] = useState<Record<string, AnkiDupStatus>>({});
  const [ipaMap, setIpaMap] = useState<Record<string, string>>({});
  const [usage, setUsage] = useState<TokenUsage | null>(null);
  const [repaired, setRepaired] = useState(false);
  const [warnings, setWarnings] = useState<AppError[]>([]);
  const [error, setError] = useState<AppError | null>(null);
  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const sessionGenRef = useRef<number>(0);
  const lastRequestIdRef = useRef<number>(0);
  const settingsRef = useRef<WithAnkiSettings>(DEFAULT_SETTINGS);
  const settingsReadyRef = useRef<Promise<WithAnkiSettings> | null>(null);
  settingsRef.current = settings;

  const refreshQueue = useCallback(async () => {
    setQueueItems(await readQueueFromStorage());
  }, []);

  const syncSnapshot = useCallback(
    (overrides: Partial<SessionSnapshot>) => {
      persistSessionSnapshot({
        mode,
        sentence,
        selectedText,
        sourceUrl,
        sourceTitle,
        truncated,
        enPayload,
        zhPayload,
        usage,
        repaired,
        warnings,
        ...overrides,
      });
    },
    [
      mode,
      sentence,
      selectedText,
      sourceUrl,
      sourceTitle,
      truncated,
      enPayload,
      zhPayload,
      usage,
      repaired,
      warnings,
    ],
  );

  const compiledBundle = useMemo(
    () =>
      compileSessionBundle({
        mode,
        sentence,
        enPayload,
        zhPayload,
        sourceTitle,
        sourceUrl,
        ipaMap,
      }),
    [mode, sentence, enPayload, zhPayload, sourceTitle, sourceUrl, ipaMap],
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
    syncSnapshot,
    setStatus,
    setError,
    setEnPayload,
    setZhPayload,
    setCheckedIds,
    setUsage,
  });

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
        setError({
          code: 'SELECTION_EMPTY',
          message: '请先选中或输入一段文本。',
          retryable: false,
        });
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
      setDupStatuses({});
      setIpaMap({});
      setWarnings([]);
      setError(null);
      setRepaired(false);
      setStatus('analyzing');

      const onRepairStart = () => {
        if (!controller.signal.aborted) setStatus('repairing');
      };

      const res =
        input.mode === 'en_study'
          ? await analyzeFn({
              mode: 'en_study',
              text: clamped.text,
              selectedText: input.selectedText,
              settings: activeSettings,
              signal: controller.signal,
              onRepairStart,
            })
          : await analyzeFn({
              mode: 'zh_to_en',
              text: clamped.text,
              selectedText: input.selectedText,
              settings: activeSettings,
              signal: controller.signal,
              onRepairStart,
            });

      if (controller.signal.aborted) return;

      if (!res.ok) {
        setStatus('error');
        setError(res.error);
        void diagnostics.record(
          {
            ts: Date.now(),
            scope: 'llm',
            action: `analyze_${input.mode}`,
            ok: false,
            durationMs: Date.now() - startedAt,
            errorCode: res.error.code,
          },
          [activeSettings.apiKey],
        );
        return;
      }

      setUsage(res.data.usage);
      setRepaired(res.data.repaired);
      setWarnings(res.data.warnings);
      void diagnostics.record(
        {
          ts: Date.now(),
          scope: 'llm',
          action: `analyze_${input.mode}`,
          ok: true,
          durationMs: Date.now() - startedAt,
          usage: res.data.usage,
          meta: { repaired: res.data.repaired },
        },
        [activeSettings.apiKey],
      );

      const nextEn = input.mode === 'en_study' ? (res.data.payload as EnStudyLlmPayload) : null;
      const nextZh = input.mode === 'zh_to_en' ? (res.data.payload as ZhToEnLlmPayload) : null;
      setEnPayload(nextEn);
      setZhPayload(nextZh);

      const initialBundle = compileSessionBundle({
        mode: input.mode,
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
        usage: res.data.usage,
        repaired: res.data.repaired,
        warnings: res.data.warnings,
      });

      if (nextEn) {
        const cleanSentence = sanitizePlainField(clamped.text);
        const lemmas = initialBundle.vocabEntries.map((v) => v.note.label);
        void sendMsg<Record<string, AnkiDupStatus>>({
          type: 'ANKI_CHECK_LEMMAS',
          payload: { sentence: cleanSentence, lemmas },
        }).then((dupRes) => {
          if (controller.signal.aborted || !dupRes.ok) return;
          setDupStatuses(dupRes.data);
          setCheckedIds((prev) => {
            const updated = { ...prev };
            for (const entry of initialBundle.vocabEntries) {
              const st = dupRes.data[entry.note.label.toLowerCase()];
              if (st?.sameSentenceExists || st?.otherSentenceExists) {
                updated[vocabCheckKey(entry.itemIndex)] = false;
              }
            }
            return updated;
          });
        });

        if (activeSettings.enableDictIpa) {
          void sendMsg<Record<string, string>>({
            type: 'DICT_LOOKUP_IPA',
            payload: { words: lemmas },
          }).then((ipaRes) => {
            if (!controller.signal.aborted && ipaRes.ok) setIpaMap(ipaRes.data);
          });
        }
      }
    },
    [actions.resetInteractionState, analyzeFn, sendMsg],
  );

  // Cold-start race-free consumer: await settingsPromise before running any pendingSelection.
  useEffect(() => {
    let mounted = true;
    const settingsPromise = loadSettingsFn().then((loaded) => {
      if (mounted) {
        setSettings(loaded);
        settingsRef.current = loaded;
      }
      return loaded;
    });
    settingsReadyRef.current = settingsPromise;

    const consumePending = async (pending: PendingSelection | undefined) => {
      if (!mounted || !pending || pending.requestId <= lastRequestIdRef.current) return;
      lastRequestIdRef.current = pending.requestId;
      if (typeof chrome !== 'undefined' && chrome.storage?.session) {
        await chrome.storage.session.remove(STORAGE_KEYS.PENDING_SELECTION);
      }
      void sendMsg({ type: 'REFRESH_QUEUE_BADGE' });
      const loaded = await (settingsReadyRef.current ?? settingsPromise);
      if (!mounted || pending.requestId !== lastRequestIdRef.current) return;
      await runAnalysis({
        sentence: pending.sentence,
        selectedText: pending.selectedText,
        mode: pending.mode,
        sourceUrl: pending.sourceUrl,
        sourceTitle: pending.sourceTitle,
        truncated: pending.truncated,
        overrideSettings: loaded,
      });
    };

    void (async () => {
      await settingsPromise;
      if (!mounted) return;
      await refreshQueue();
      const { pending, snapshot } = await readInitialSessionStorage();
      if (pending) {
        await consumePending(pending);
        return;
      }
      if (snapshot && mounted) {
        setModeState(snapshot.mode);
        setSentence(snapshot.sentence);
        setSelectedText(snapshot.selectedText);
        setSourceUrl(snapshot.sourceUrl);
        setSourceTitle(snapshot.sourceTitle);
        setTruncated(snapshot.truncated);
        setEnPayload(snapshot.enPayload);
        setZhPayload(snapshot.zhPayload);
        setUsage(snapshot.usage);
        setRepaired(snapshot.repaired);
        setWarnings(snapshot.warnings);
        const restored = compileSessionBundle({
          mode: snapshot.mode,
          sentence: snapshot.sentence,
          enPayload: snapshot.enPayload,
          zhPayload: snapshot.zhPayload,
          sourceTitle: snapshot.sourceTitle,
          sourceUrl: snapshot.sourceUrl,
          ipaMap: {},
        });
        setCheckedIds(buildInitialCheckedIds(restored, snapshot.mode));
        setStatus('ready');
      }
    })();

    const onStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      const pendingChange = changes[STORAGE_KEYS.PENDING_SELECTION];
      if (areaName === 'session' && pendingChange?.newValue) {
        void consumePending(pendingChange.newValue as PendingSelection);
      }
      const queueChange = changes[STORAGE_KEYS.OFFLINE_QUEUE];
      if (areaName === 'local' && queueChange) {
        const next = queueChange.newValue;
        setQueueItems(Array.isArray(next) ? (next as QueueItem[]) : []);
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(onStorageChanged);
    }
    return () => {
      mounted = false;
      abortRef.current?.abort();
      actions.cancelFollowup();
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(onStorageChanged);
      }
    };
  }, [actions.cancelFollowup, loadSettingsFn, refreshQueue, runAnalysis, sendMsg]);

  const setMode = useCallback(
    (nextMode: StudyMode) => {
      abortRef.current?.abort();
      actions.cancelFollowup();
      sessionGenRef.current += 1;
      setModeState(nextMode);
      setError(null);
      actions.setImportSummary(null);
      setStatus((prev) => (prev === 'analyzing' || prev === 'repairing' ? 'idle' : prev));
    },
    [actions.cancelFollowup, actions.setImportSummary],
  );

  const persistSettings = useCallback(
    async (next: WithAnkiSettings) => {
      setSettings(next);
      settingsRef.current = next;
      settingsReadyRef.current = Promise.resolve(next);
      await saveSettingsFn(next);
    },
    [saveSettingsFn],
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
    dupStatuses,
    usage,
    repaired,
    warnings,
    error,
    importSummary: actions.importSummary,
    followups: actions.followups,
    followupBusy: actions.followupBusy,
    queueItems,
    compiledBundle,
    selectedNotes,
    toggleNote: actions.toggleNote,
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
