import type { RefObject } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import type {
  DisplayMode,
  PendingSelection,
  QueueItem,
  Result,
  RuntimeMessage,
  StudyMode,
  WithAnkiSettings,
} from '../../shared/contracts';
import {
  clearPendingSelection,
  persistSessionSnapshot,
  readInitialSessionStorage,
  readSessionSnapshot,
  type SessionSnapshot,
  shouldConsumePendingSelection,
  subscribeSessionStorage,
} from './session-bridge';

/**
 * Persists the current session snapshot with a 150ms debounce while flushing immediately on
 * `pagehide` / unmount so Dock handoff (`切换到右侧边栏`) never drops recent inline edits.
 */
export function useDebouncedSnapshotPersistence(snapshot: SessionSnapshot | null): void {
  const dirtyRef = useRef<SessionSnapshot | null>(null);

  useEffect(() => {
    dirtyRef.current = snapshot;
    if (!snapshot) return;
    const timer = window.setTimeout(() => {
      if (dirtyRef.current === snapshot) {
        dirtyRef.current = null;
        persistSessionSnapshot(snapshot);
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [snapshot]);

  useEffect(() => {
    const flush = () => {
      if (!dirtyRef.current) return;
      const toWrite = dirtyRef.current;
      dirtyRef.current = null;
      persistSessionSnapshot(toWrite);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);
}

interface SessionLifecycleParams {
  surface: DisplayMode;
  loadSettingsFn: () => Promise<WithAnkiSettings>;
  sendMsg: <T>(msg: RuntimeMessage) => Promise<Result<T>>;
  refreshQueue: () => Promise<void>;
  setSettings: (s: WithAnkiSettings) => void;
  setQueueItems: (items: QueueItem[]) => void;
  settingsRef: RefObject<WithAnkiSettings>;
  settingsReadyRef: RefObject<Promise<WithAnkiSettings> | null>;
  sessionGenRef: RefObject<number>;
  abortRef: RefObject<AbortController | null>;
  cancelFollowup: () => void;
  restoreSnapshot: (snapshot: SessionSnapshot, activeSettings: WithAnkiSettings) => void;
  runAnalysis: (input: {
    sentence: string;
    selectedText?: string;
    mode: StudyMode;
    sourceUrl?: string;
    sourceTitle?: string;
    truncated?: boolean;
    overrideSettings?: WithAnkiSettings;
  }) => Promise<void>;
}

/**
 * Cold-start race-free lifecycle hook for Side Panel and Floating surfaces:
 * - Awaits settings before consuming pendingSelection
 * - Synchronizes SETTINGS / SESSION_KEYS across surfaces with latest-wins sequencing
 * - Restores snapshots on cold-start or Floating -> Side Panel dock handoff
 */
export function useSessionLifecycle(params: SessionLifecycleParams): void {
  const lastRequestIdRef = useRef<number>(0);
  const pendingSeenRef = useRef<boolean>(false);
  const reloadSeqRef = useRef<number>(0);

  useEffect(() => {
    let mounted = true;

    const reloadSettings = () => {
      const seq = ++reloadSeqRef.current;
      const p = params.loadSettingsFn().then((loaded) => {
        if (mounted && seq === reloadSeqRef.current) {
          params.setSettings(loaded);
          params.settingsRef.current = loaded;
        }
        return params.settingsRef.current;
      });
      params.settingsReadyRef.current = p;
      return p;
    };

    const settingsPromise = reloadSettings();

    const hostTabIdPromise: Promise<number | null> =
      params.surface === 'floating'
        ? params
            .sendMsg<number | null>({ type: 'GET_SENDER_TAB_ID' })
            .then((res) => (res.ok && typeof res.data === 'number' ? res.data : null))
            .catch(() => null)
        : Promise.resolve(null);

    const consumePending = async (pending: PendingSelection | undefined) => {
      if (!mounted || !pending || pending.requestId <= lastRequestIdRef.current) return;
      const hostTabId = await hostTabIdPromise;
      if (!mounted || !shouldConsumePendingSelection(pending, params.surface, hostTabId)) return;
      if (pending.requestId <= lastRequestIdRef.current) return;
      pendingSeenRef.current = true;
      lastRequestIdRef.current = pending.requestId;
      await clearPendingSelection(pending.requestId);
      void params.sendMsg({ type: 'REFRESH_QUEUE_BADGE' });
      const loaded = await (params.settingsReadyRef.current ?? settingsPromise);
      if (!mounted || pending.requestId !== lastRequestIdRef.current) return;
      await params.runAnalysis({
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
      try {
        const loadedSettings = await settingsPromise;
        if (!mounted) return;
        await params.refreshQueue();
        const [{ pending, snapshot }, hostTabId] = await Promise.all([
          readInitialSessionStorage(),
          hostTabIdPromise,
        ]);
        if (pending && shouldConsumePendingSelection(pending, params.surface, hostTabId)) {
          await consumePending(pending);
          return;
        }
        if (
          snapshot &&
          mounted &&
          !pendingSeenRef.current &&
          lastRequestIdRef.current === 0 &&
          params.sessionGenRef.current === 0
        ) {
          params.restoreSnapshot(snapshot, loadedSettings);
        }
      } catch {
        // Best-effort cold-start recovery; never leave unhandled storage rejections.
      }
    })();

    const unsubscribe = subscribeSessionStorage({
      onPending: (nextPending) => {
        void consumePending(nextPending).catch(() => {});
      },
      onQueue: params.setQueueItems,
      onSettingsChanged: () => {
        void reloadSettings().catch(() => {});
      },
      onDockHandoff: () => {
        if (params.surface !== 'sidepanel') return;
        void (async () => {
          try {
            const [snap, loaded] = await Promise.all([
              readSessionSnapshot(),
              params.settingsReadyRef.current ?? settingsPromise,
            ]);
            if (mounted && snap) {
              params.restoreSnapshot(snap, loaded);
            }
          } catch {
            // Ignore transient storage read failures during dock handoff.
          }
        })();
      },
    });

    return () => {
      mounted = false;
      params.abortRef.current?.abort();
      params.cancelFollowup();
      unsubscribe();
    };
  }, [
    params.abortRef,
    params.cancelFollowup,
    params.loadSettingsFn,
    params.refreshQueue,
    params.restoreSnapshot,
    params.runAnalysis,
    params.sendMsg,
    params.sessionGenRef,
    params.setQueueItems,
    params.setSettings,
    params.settingsReadyRef,
    params.settingsRef,
    params.surface,
  ]);
}
