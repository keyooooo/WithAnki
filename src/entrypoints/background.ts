import { defineBackground } from 'wxt/utils/define-background';
import {
  handleBackgroundRpc,
  recoverStaleSyncingQueue,
  setFallbackPendingBadge,
} from '../core/background-rpc';
import { isPdfOrRestrictedUrl, isTrustedExtensionSender } from '../core/routing-guards';
import { clampSelectionLength, detectStudyMode } from '../core/sentence';
import {
  DEFAULT_UI_PREFS,
  type DisplayMode,
  loadUiPrefs,
  type PendingSelection,
  type Result,
  type RuntimeMessage,
  STORAGE_KEYS,
  sanitizeUiPrefs,
} from '../shared/contracts';

const CONTEXT_MENU_FLOATING = 'withanki-learn-floating';
const CONTEXT_MENU_SIDEPANEL = 'withanki-learn-sidepanel';
const CONTEXT_MENU_LEGACY = 'withanki-learn-selection';

type CachedFrameSelection = Omit<PendingSelection, 'requestId' | 'createdAt'>;

const CONTENT_SCRIPT_ALLOWED_TYPES = new Set<RuntimeMessage['type']>([
  'CACHE_ACTIVE_SELECTION',
  'CLEAR_ACTIVE_SELECTION',
  'SELECTION_TRIGGER',
  'OPEN_SIDEPANEL_FROM_FLOAT',
]);

let lastRequestId = 0;
let cachedDisplayMode: DisplayMode = DEFAULT_UI_PREFS.displayMode;
let prefsLoaded = false;
let menuSyncSeq = 0;
let activeSelectionChain: Promise<void> = Promise.resolve();

function nextRequestId(): number {
  lastRequestId = Math.max(Date.now() * 1000, lastRequestId + 1);
  return lastRequestId;
}

function getAllowedExtensionBaseUrls(): string[] {
  const urls = new Set<string>();
  if (chrome.runtime?.id) urls.add(`chrome-extension://${chrome.runtime.id}/`);
  try {
    const root = chrome.runtime.getURL('');
    if (root) urls.add(root.endsWith('/') ? root : `${root}/`);
    const dynamicOrigin = new URL(chrome.runtime.getURL('sidepanel.html')).origin;
    if (dynamicOrigin && dynamicOrigin !== 'null') urls.add(`${dynamicOrigin}/`);
  } catch {
    // ignore in minimal test stubs
  }
  return [...urls];
}

function syncContextMenuForMode(mode: DisplayMode): void {
  if (!chrome.contextMenus?.removeAll) return;
  const seq = ++menuSyncSeq;
  const menuId = mode === 'sidepanel' ? CONTEXT_MENU_SIDEPANEL : CONTEXT_MENU_FLOATING;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime?.lastError;
    if (seq !== menuSyncSeq) return;
    chrome.contextMenus.create(
      {
        id: menuId,
        title: '用 WithAnki 学习选中内容',
        contexts: ['selection'],
      },
      () => {
        void chrome.runtime?.lastError;
      },
    );
  });
}

async function readActiveSelectionMapRaw(): Promise<Record<string, CachedFrameSelection>> {
  const raw = await chrome.storage.session.get(STORAGE_KEYS.ACTIVE_SELECTIONS);
  const map = raw[STORAGE_KEYS.ACTIVE_SELECTIONS];
  return map && typeof map === 'object' ? (map as Record<string, CachedFrameSelection>) : {};
}

async function getActiveSelectionMap(): Promise<Record<string, CachedFrameSelection>> {
  await activeSelectionChain;
  return readActiveSelectionMapRaw();
}

function setActiveSelection(tabId: number, payload: CachedFrameSelection | null): Promise<void> {
  const task = activeSelectionChain.then(async () => {
    const map = await readActiveSelectionMapRaw();
    if (payload) {
      map[String(tabId)] = payload;
    } else {
      delete map[String(tabId)];
    }
    await chrome.storage.session.set({ [STORAGE_KEYS.ACTIVE_SELECTIONS]: map });
  });
  activeSelectionChain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

async function writePendingSelection(
  payload: Omit<PendingSelection, 'requestId' | 'createdAt'>,
): Promise<PendingSelection> {
  const pending: PendingSelection = {
    ...payload,
    requestId: nextRequestId(),
    createdAt: Date.now(),
  };
  await chrome.storage.session.set({ [STORAGE_KEYS.PENDING_SELECTION]: pending });
  return pending;
}

function openSidePanelSafely(windowId: number | undefined): Promise<boolean> {
  if (windowId === undefined || !chrome.sidePanel?.open) {
    return Promise.resolve(false);
  }
  return chrome.sidePanel.open({ windowId }).then(
    () => true,
    () => false,
  );
}

function sendOpenFloatingToTopFrame(
  tabId: number | undefined,
  anchor?: { left: number; top: number; right: number; bottom: number } | null,
): Promise<boolean> {
  if (tabId === undefined) return Promise.resolve(false);
  return new Promise((resolve) => {
    const msg: RuntimeMessage =
      anchor !== undefined
        ? { type: 'OPEN_FLOATING_WINDOW', payload: { anchor } }
        : { type: 'OPEN_FLOATING_WINDOW' };
    try {
      chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }, () => {
        resolve(!chrome.runtime.lastError);
      });
    } catch {
      resolve(false);
    }
  });
}

function makeInternalError(err: unknown): Result<never> {
  return {
    ok: false,
    error: {
      code: 'ANKI_UNKNOWN_ERROR',
      message: err instanceof Error ? err.message : String(err),
      retryable: true,
    },
  };
}

export default defineBackground(() => {
  void chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
  void recoverStaleSyncingQueue().catch(() => {});
  const prefsReady = loadUiPrefs()
    .then((prefs) => {
      if (!prefsLoaded) {
        cachedDisplayMode = prefs.displayMode;
        prefsLoaded = true;
      }
      return cachedDisplayMode;
    })
    .catch(() => {
      prefsLoaded = true;
      return cachedDisplayMode;
    });

  chrome.storage.onChanged.addListener((changes, area) => {
    const uiChange = changes[STORAGE_KEYS.UI_PREFS];
    if (area === 'local' && uiChange?.newValue) {
      const wasLoaded = prefsLoaded;
      const prevMode = uiChange.oldValue
        ? sanitizeUiPrefs(uiChange.oldValue).displayMode
        : undefined;
      const next = sanitizeUiPrefs(uiChange.newValue);
      const changed =
        !wasLoaded ||
        next.displayMode !== cachedDisplayMode ||
        (prevMode !== undefined && prevMode !== next.displayMode);
      cachedDisplayMode = next.displayMode;
      prefsLoaded = true;
      if (changed) syncContextMenuForMode(next.displayMode);
    }
  });

  chrome.runtime.onInstalled.addListener(() => {
    void prefsReady.then((mode) => syncContextMenuForMode(mode));
    void recoverStaleSyncingQueue().catch(() => {});
  });

  chrome.runtime.onStartup?.addListener(() => {
    void recoverStaleSyncingQueue().catch(() => {});
  });

  // Context menu encodes displayMode in menuItemId so SW cold-start still opens Side Panel synchronously.
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    const menuId = String(info.menuItemId);
    if (
      menuId !== CONTEXT_MENU_FLOATING &&
      menuId !== CONTEXT_MENU_SIDEPANEL &&
      menuId !== CONTEXT_MENU_LEGACY
    ) {
      return;
    }
    const rawText = info.selectionText?.trim() ?? '';
    if (!rawText) return;
    const pageUrl = info.pageUrl ?? tab?.url ?? '';
    const restricted = isPdfOrRestrictedUrl(pageUrl);
    const syncSidePanel =
      restricted ||
      menuId === CONTEXT_MENU_SIDEPANEL ||
      (menuId === CONTEXT_MENU_LEGACY && cachedDisplayMode === 'sidepanel');
    const openSidePanelPromise = syncSidePanel
      ? openSidePanelSafely(tab?.windowId)
      : Promise.resolve(false);

    const clamped = clampSelectionLength(rawText, rawText);
    const subFrameAnchor = info.frameId && info.frameId !== 0 ? null : undefined;
    void (async () => {
      const mode =
        menuId === CONTEXT_MENU_SIDEPANEL
          ? 'sidepanel'
          : menuId === CONTEXT_MENU_FLOATING
            ? 'floating'
            : prefsLoaded
              ? cachedDisplayMode
              : await prefsReady;
      if (menuId === CONTEXT_MENU_LEGACY) syncContextMenuForMode(mode);
      const useSidePanel = restricted || mode === 'sidepanel';
      const pending = await writePendingSelection({
        tabId: tab?.id,
        targetSurface: useSidePanel ? 'sidepanel' : 'floating',
        sentence: clamped.text,
        selectedText: rawText.slice(0, 120),
        mode: detectStudyMode(clamped.text),
        sourceUrl: pageUrl,
        sourceTitle: tab?.title ?? '',
        truncated: clamped.truncated,
      });
      if (useSidePanel) {
        const opened = syncSidePanel
          ? await openSidePanelPromise
          : await openSidePanelSafely(tab?.windowId);
        if (!opened) await setFallbackPendingBadge();
        return;
      }
      const openedFloat = await sendOpenFloatingToTopFrame(tab?.id, subFrameAnchor);
      if (!openedFloat) {
        await chrome.storage.session.set({
          [STORAGE_KEYS.PENDING_SELECTION]: { ...pending, targetSurface: 'sidepanel' },
        });
        await setFallbackPendingBadge();
      }
    })().catch(() => {});
  });

  // Keyboard shortcut Alt+A: floating window on webpages, Side Panel when configured or restricted.
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'open-withanki') return;
    if (tab?.id === undefined) return;
    const tabId = tab.id;
    const restricted = isPdfOrRestrictedUrl(tab.url);
    const syncSidePanel = restricted || (prefsLoaded && cachedDisplayMode === 'sidepanel');
    const openSidePanelPromise = syncSidePanel
      ? openSidePanelSafely(tab.windowId)
      : Promise.resolve(false);
    void (async () => {
      const mode = prefsLoaded ? cachedDisplayMode : await prefsReady;
      const useSidePanel = restricted || mode === 'sidepanel';
      // Attempt opening Side Panel immediately after prefsReady (before extra storage I/O).
      const lateOpenPromise =
        useSidePanel && !syncSidePanel ? openSidePanelSafely(tab.windowId) : openSidePanelPromise;
      const map = await getActiveSelectionMap();
      const cached = map[String(tabId)];
      let pending: PendingSelection | null = null;
      if (cached) {
        pending = await writePendingSelection({
          ...cached,
          tabId,
          targetSurface: useSidePanel ? 'sidepanel' : 'floating',
        });
      }
      if (useSidePanel) {
        if (!(await lateOpenPromise)) await setFallbackPendingBadge();
        return;
      }
      const openedFloat = await sendOpenFloatingToTopFrame(tabId);
      if (!openedFloat) {
        if (pending) {
          await chrome.storage.session.set({
            [STORAGE_KEYS.PENDING_SELECTION]: { ...pending, targetSurface: 'sidepanel' },
          });
        }
        await setFallbackPendingBadge();
      }
    })().catch(() => {});
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void setActiveSelection(tabId, null).catch(() => {});
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'loading' || changeInfo.url) {
      void setActiveSelection(tabId, null).catch(() => {});
    }
  });

  chrome.runtime.onMessage.addListener(
    (msg: RuntimeMessage, sender, sendResponse: (res: Result<unknown>) => void) => {
      const trustedExtensionPage = isTrustedExtensionSender(
        sender,
        chrome.runtime?.id ?? '',
        getAllowedExtensionBaseUrls(),
      );
      if (!trustedExtensionPage && !CONTENT_SCRIPT_ALLOWED_TYPES.has(msg.type)) {
        sendResponse({
          ok: false,
          error: {
            code: 'HOST_PERMISSION_DENIED',
            message: '内容脚本无权调用后台特权操作。',
            retryable: false,
          },
        });
        return false;
      }

      if (msg.type === 'GET_SENDER_TAB_ID') {
        sendResponse({ ok: true, data: sender.tab?.id ?? null });
        return false;
      }

      if (msg.type === 'CACHE_ACTIVE_SELECTION') {
        if (sender.tab?.id !== undefined) {
          void setActiveSelection(sender.tab.id, { ...msg.payload, tabId: sender.tab.id }).catch(
            () => {},
          );
        }
        sendResponse({ ok: true, data: null });
        return false;
      }

      if (msg.type === 'CLEAR_ACTIVE_SELECTION') {
        if (sender.tab?.id !== undefined) {
          void setActiveSelection(sender.tab.id, null).catch(() => {});
        }
        sendResponse({ ok: true, data: null });
        return false;
      }

      if (msg.type === 'OPEN_SIDEPANEL_FROM_FLOAT') {
        const openPromise = openSidePanelSafely(sender.tab?.windowId);
        void (async () => {
          try {
            const tabId = sender.tab?.id;
            const sess = await chrome.storage.session.get([
              STORAGE_KEYS.PENDING_SELECTION,
              STORAGE_KEYS.SESSION_SNAPSHOT,
            ]);
            const pending = sess[STORAGE_KEYS.PENDING_SELECTION] as PendingSelection | undefined;
            const snapshot = sess[STORAGE_KEYS.SESSION_SNAPSHOT] as
              | { sentence?: string }
              | undefined;
            if (
              tabId !== undefined &&
              pending &&
              pending.tabId === tabId &&
              pending.targetSurface === 'floating'
            ) {
              await writePendingSelection({
                tabId: pending.tabId,
                targetSurface: 'sidepanel',
                sentence: pending.sentence,
                selectedText: pending.selectedText,
                mode: pending.mode,
                sourceUrl: pending.sourceUrl,
                sourceTitle: pending.sourceTitle,
                truncated: pending.truncated,
              });
            } else if (snapshot?.sentence) {
              // Notify any already-open Side Panel to reload the latest Floating session snapshot without re-running LLM.
              await chrome.storage.session.set({
                [STORAGE_KEYS.DOCK_HANDOFF]: { handoffId: nextRequestId(), tabId, ts: Date.now() },
              });
            }
            if (await openPromise) {
              sendResponse({ ok: true, data: null });
            } else {
              await setFallbackPendingBadge();
              sendResponse({
                ok: false,
                error: {
                  code: 'SIDE_PANEL_GESTURE_REQUIRED',
                  message: '请点击浏览器右上角 WithAnki 图标打开侧边栏。',
                  retryable: false,
                },
              });
            }
          } catch (err) {
            sendResponse(makeInternalError(err));
          }
        })();
        return true;
      }

      if (msg.type === 'SELECTION_TRIGGER') {
        const subFrameRestricted = Boolean(
          msg.fromSubFrame && isPdfOrRestrictedUrl(sender.tab?.url),
        );
        const syncSidePanel =
          subFrameRestricted ||
          msg.displayMode === 'sidepanel' ||
          (!msg.displayMode && prefsLoaded && cachedDisplayMode === 'sidepanel');
        const openPromise = syncSidePanel
          ? openSidePanelSafely(sender.tab?.windowId)
          : Promise.resolve(false);

        void (async () => {
          try {
            const requestedMode =
              msg.displayMode ?? (prefsLoaded ? cachedDisplayMode : await prefsReady);
            const effectiveMode: DisplayMode = subFrameRestricted ? 'sidepanel' : requestedMode;
            if (effectiveMode === 'floating') {
              const pending = await writePendingSelection({
                ...msg.payload,
                tabId: sender.tab?.id,
                targetSurface: 'floating',
              });
              if (msg.fromSubFrame && sender.tab?.id !== undefined) {
                const opened = await sendOpenFloatingToTopFrame(sender.tab.id, null);
                if (!opened) {
                  await chrome.storage.session.set({
                    [STORAGE_KEYS.PENDING_SELECTION]: { ...pending, targetSurface: 'sidepanel' },
                  });
                  await setFallbackPendingBadge();
                  sendResponse({
                    ok: false,
                    error: {
                      code: 'SIDE_PANEL_GESTURE_REQUIRED',
                      message: '已抓取句子，请点击右上角 WithAnki 图标打开侧边栏。',
                      retryable: false,
                    },
                  });
                  return;
                }
              }
              sendResponse({ ok: true, data: { displayMode: 'floating' } });
              return;
            }

            await writePendingSelection({
              ...msg.payload,
              tabId: sender.tab?.id,
              targetSurface: 'sidepanel',
            });
            const opened = syncSidePanel
              ? await openPromise
              : await openSidePanelSafely(sender.tab?.windowId);
            if (opened) {
              sendResponse({ ok: true, data: { displayMode: 'sidepanel' } });
            } else {
              await setFallbackPendingBadge();
              sendResponse({
                ok: false,
                error: {
                  code: 'SIDE_PANEL_GESTURE_REQUIRED',
                  message: '已抓取句子，请点击右上角 WithAnki 图标打开侧边栏。',
                  retryable: false,
                },
              });
            }
          } catch (err) {
            sendResponse(makeInternalError(err));
          }
        })();
        return true;
      }

      void handleBackgroundRpc(msg)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse(makeInternalError(err)));
      return true;
    },
  );
});
