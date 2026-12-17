import { defineBackground } from 'wxt/utils/define-background';
import {
  handleBackgroundRpc,
  refreshQueueBadge,
  setFallbackPendingBadge,
} from '../core/background-rpc';
import { isPdfOrRestrictedUrl, isTrustedExtensionSender } from '../core/routing-guards';
import { clampSelectionLength, detectStudyMode } from '../core/sentence';
import { loadUiPrefs } from '../core/settings-store';
import {
  DEFAULT_UI_PREFS,
  type DisplayMode,
  type PendingSelection,
  type Result,
  type RuntimeMessage,
  STORAGE_KEYS,
  type UiPrefs,
} from '../shared/contracts';

const CONTEXT_MENU_ID = 'withanki-learn-selection';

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

async function getActiveSelectionMap(): Promise<Record<string, CachedFrameSelection>> {
  const raw = await chrome.storage.session.get(STORAGE_KEYS.ACTIVE_SELECTIONS);
  const map = raw[STORAGE_KEYS.ACTIVE_SELECTIONS];
  return map && typeof map === 'object' ? (map as Record<string, CachedFrameSelection>) : {};
}

async function setActiveSelection(
  tabId: number,
  payload: CachedFrameSelection | null,
): Promise<void> {
  const map = await getActiveSelectionMap();
  if (payload) {
    map[String(tabId)] = payload;
  } else {
    delete map[String(tabId)];
  }
  await chrome.storage.session.set({ [STORAGE_KEYS.ACTIVE_SELECTIONS]: map });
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

export default defineBackground(() => {
  void chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
  void refreshQueueBadge();
  const prefsReady = loadUiPrefs().then((prefs) => {
    cachedDisplayMode = prefs.displayMode;
    prefsLoaded = true;
    return prefs.displayMode;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    const uiChange = changes[STORAGE_KEYS.UI_PREFS];
    if (area === 'local' && uiChange?.newValue) {
      const next = uiChange.newValue as Partial<UiPrefs>;
      if (next.displayMode === 'floating' || next.displayMode === 'sidepanel') {
        cachedDisplayMode = next.displayMode;
        prefsLoaded = true;
      }
    }
  });

  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: CONTEXT_MENU_ID,
        title: '用 WithAnki 学习选中内容',
        contexts: ['selection'],
      });
    });
    void refreshQueueBadge();
  });

  // Context menu: opens floating window on normal webpages in floating mode, or Side Panel for PDF/sidepanel mode.
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== CONTEXT_MENU_ID) return;
    const pageUrl = info.pageUrl ?? tab?.url ?? '';
    const restricted = isPdfOrRestrictedUrl(pageUrl);
    const syncSidePanel = restricted || cachedDisplayMode === 'sidepanel';
    const openSidePanelPromise = syncSidePanel
      ? openSidePanelSafely(tab?.windowId)
      : Promise.resolve(false);

    const rawText = info.selectionText?.trim() ?? '';
    if (!rawText) return;
    const clamped = clampSelectionLength(rawText, rawText);
    const subFrameAnchor = info.frameId && info.frameId !== 0 ? null : undefined;
    void (async () => {
      const mode = prefsLoaded ? cachedDisplayMode : await prefsReady;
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
    })();
  });

  // Keyboard shortcut Alt+A: floating window on webpages (no sidepanel reflow), Side Panel when configured.
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'open-withanki') return;
    const restricted = isPdfOrRestrictedUrl(tab?.url);
    const syncSidePanel = restricted || cachedDisplayMode === 'sidepanel';
    const openSidePanelPromise = syncSidePanel
      ? openSidePanelSafely(tab?.windowId)
      : Promise.resolve(false);
    if (tab?.id === undefined) return;
    const tabId = tab.id;
    void (async () => {
      const mode = prefsLoaded ? cachedDisplayMode : await prefsReady;
      const useSidePanel = restricted || mode === 'sidepanel';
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
        const opened = syncSidePanel
          ? await openSidePanelPromise
          : await openSidePanelSafely(tab?.windowId);
        if (!opened) await setFallbackPendingBadge();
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
    })();
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void setActiveSelection(tabId, null);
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
          void setActiveSelection(sender.tab.id, { ...msg.payload, tabId: sender.tab.id });
        }
        sendResponse({ ok: true, data: null });
        return false;
      }

      if (msg.type === 'CLEAR_ACTIVE_SELECTION') {
        if (sender.tab?.id !== undefined) {
          void setActiveSelection(sender.tab.id, null);
        }
        sendResponse({ ok: true, data: null });
        return false;
      }

      if (msg.type === 'OPEN_SIDEPANEL_FROM_FLOAT') {
        const openPromise = openSidePanelSafely(sender.tab?.windowId);
        void (async () => {
          const tabId = sender.tab?.id;
          if (tabId !== undefined) {
            const [map, sess] = await Promise.all([
              getActiveSelectionMap(),
              chrome.storage.session.get([
                STORAGE_KEYS.PENDING_SELECTION,
                STORAGE_KEYS.SESSION_SNAPSHOT,
              ]),
            ]);
            const pending = sess[STORAGE_KEYS.PENDING_SELECTION] as PendingSelection | undefined;
            const snapshot = sess[STORAGE_KEYS.SESSION_SNAPSHOT] as
              | { sentence?: string }
              | undefined;
            const cached = map[String(tabId)];
            if (pending && pending.tabId === tabId && pending.targetSurface === 'floating') {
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
            } else if (cached && snapshot?.sentence !== cached.sentence) {
              await writePendingSelection({ ...cached, tabId, targetSurface: 'sidepanel' });
            }
          }
          if (await openPromise) {
            sendResponse({ ok: true, data: null });
          } else {
            sendResponse({
              ok: false,
              error: {
                code: 'SIDE_PANEL_GESTURE_REQUIRED',
                message: '请点击浏览器右上角 WithAnki 图标打开侧边栏。',
                retryable: false,
              },
            });
          }
        })();
        return true;
      }

      if (msg.type === 'SELECTION_TRIGGER') {
        const effectiveMode = msg.displayMode ?? cachedDisplayMode;
        if (effectiveMode === 'floating') {
          void (async () => {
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
          })();
          return true;
        }

        // Sidepanel mode: call sidePanel.open synchronously before any await to preserve user gesture.
        const openPromise = openSidePanelSafely(sender.tab?.windowId);
        void (async () => {
          await writePendingSelection({
            ...msg.payload,
            tabId: sender.tab?.id,
            targetSurface: 'sidepanel',
          });
          if (await openPromise) {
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
        })();
        return true;
      }

      void handleBackgroundRpc(msg)
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: {
              code: 'ANKI_UNKNOWN_ERROR',
              message: err instanceof Error ? err.message : String(err),
              retryable: true,
            },
          }),
        );
      return true;
    },
  );
});
