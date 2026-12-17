import { defineBackground } from 'wxt/utils/define-background';
import { AnkiClient, LegacyV6AnkiTransport } from '../core/anki-client';
import { DiagnosticsStore } from '../core/diagnostics';
import { lookupIpaBatch } from '../core/dict-client';
import { runImportBatch, syncOfflineQueueItems } from '../core/import-orchestrator';
import { OfflineQueueStore } from '../core/queue-store';
import { clampSelectionLength, detectStudyMode } from '../core/sentence';
import { loadSettings } from '../core/settings-store';
import {
  NOTE_TYPES,
  type PendingSelection,
  type Result,
  type RuntimeMessage,
  STORAGE_KEYS,
} from '../shared/contracts';

const CONTEXT_MENU_ID = 'withanki-learn-selection';

type CachedFrameSelection = Omit<PendingSelection, 'requestId' | 'createdAt'>;

const CONTENT_SCRIPT_ALLOWED_TYPES = new Set<RuntimeMessage['type']>([
  'CACHE_ACTIVE_SELECTION',
  'CLEAR_ACTIVE_SELECTION',
  'SELECTION_TRIGGER',
]);

const queueStore = new OfflineQueueStore();
const diagnostics = new DiagnosticsStore();

let lastRequestId = 0;
let syncInProgress = false;

function nextRequestId(): number {
  lastRequestId = Math.max(Date.now() * 1000, lastRequestId + 1);
  return lastRequestId;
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

async function refreshQueueBadge(): Promise<void> {
  const items = await queueStore.list();
  const count = items.length;
  await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
  if (count > 0) {
    await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
  }
}

function openSidePanelSafely(windowId: number | undefined): Promise<boolean> {
  if (windowId === undefined || !chrome.sidePanel?.open) {
    return Promise.resolve(false);
  }
  // Attach rejection handler immediately so SW never emits unhandledrejection before await.
  return chrome.sidePanel.open({ windowId }).then(
    () => true,
    () => false,
  );
}

async function checkMultiCardTip(): Promise<boolean> {
  const raw = await chrome.storage.local.get(STORAGE_KEYS.MULTI_CARD_TIP_SHOWN);
  return Boolean(raw[STORAGE_KEYS.MULTI_CARD_TIP_SHOWN]);
}

async function markMultiCardTipShown(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.MULTI_CARD_TIP_SHOWN]: true });
}

export default defineBackground(() => {
  void chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
  void refreshQueueBadge();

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

  // Context menu works everywhere including Chrome built-in PDF Viewer.
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== CONTEXT_MENU_ID) return;
    void openSidePanelSafely(tab?.windowId);
    const rawText = info.selectionText?.trim() ?? '';
    if (!rawText) return;
    const clamped = clampSelectionLength(rawText, rawText);
    void writePendingSelection({
      tabId: tab?.id,
      sentence: clamped.text,
      selectedText: rawText.slice(0, 120),
      mode: detectStudyMode(clamped.text),
      sourceUrl: info.pageUrl ?? tab?.url ?? '',
      sourceTitle: tab?.title ?? '',
      truncated: clamped.truncated,
    });
  });

  // Keyboard shortcut Alt+A: MUST call sidePanel.open synchronously on line 1.
  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'open-withanki') return;
    void openSidePanelSafely(tab?.windowId);
    if (tab?.id === undefined) return;
    void getActiveSelectionMap().then((map) => {
      const cached = map[String(tab.id)];
      if (cached) void writePendingSelection({ ...cached, tabId: tab.id });
    });
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void setActiveSelection(tabId, null);
  });

  chrome.runtime.onMessage.addListener(
    (msg: RuntimeMessage, sender, sendResponse: (res: Result<unknown>) => void) => {
      // Enforce sender boundary: content scripts (sender.tab !== undefined) cannot call privileged actions.
      if (sender.tab !== undefined && !CONTENT_SCRIPT_ALLOWED_TYPES.has(msg.type)) {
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

      if (msg.type === 'SELECTION_TRIGGER') {
        // Call sidePanel.open synchronously before any await to preserve user gesture.
        const openPromise = openSidePanelSafely(sender.tab?.windowId);
        void (async () => {
          await writePendingSelection({ ...msg.payload, tabId: sender.tab?.id });
          const opened = await openPromise;
          if (opened) {
            sendResponse({ ok: true, data: null });
          } else {
            const qCount = (await queueStore.list()).length;
            await chrome.action.setBadgeText({ text: qCount > 0 ? String(qCount) : '1' });
            await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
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

      void handleAsyncMessage(msg)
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

async function handleAsyncMessage(msg: RuntimeMessage): Promise<Result<unknown>> {
  if (msg.type === 'REFRESH_QUEUE_BADGE') {
    await refreshQueueBadge();
    return { ok: true, data: null };
  }

  const settings = await loadSettings();

  if (msg.type === 'ANKI_TEST_AND_AUTHORIZE') {
    const anki = new AnkiClient(
      new LegacyV6AnkiTransport(msg.payload.ankiUrl, msg.payload.ankiApiKey),
    );
    const perm = await anki.requestPermission();
    if (!perm.ok) return perm;
    for (const modelName of Object.values(NOTE_TYPES)) {
      const mRes = await anki.ensureNoteType(modelName);
      if (!mRes.ok) return mRes;
    }
    return { ok: true, data: { granted: true, models: Object.values(NOTE_TYPES) } };
  }

  if (msg.type === 'ANKI_CHECK_LEMMAS') {
    const anki = new AnkiClient(new LegacyV6AnkiTransport(settings.ankiUrl, settings.ankiApiKey));
    return anki.findLemmaStatuses(msg.payload.sentence, msg.payload.lemmas);
  }

  if (msg.type === 'DICT_LOOKUP_IPA') {
    const data = await lookupIpaBatch(msg.payload.words);
    return { ok: true, data };
  }

  if (msg.type === 'IMPORT_BATCH') {
    const anki = new AnkiClient(new LegacyV6AnkiTransport(settings.ankiUrl, settings.ankiApiKey));
    const summary = await runImportBatch(
      msg.payload.deckName || settings.deckName,
      msg.payload.notes,
      msg.payload.sentencePlainForTts,
      settings,
      {
        anki,
        queue: queueStore,
        diagnostics,
        checkMultiCardTip,
        markMultiCardTipShown,
      },
    );
    await refreshQueueBadge();
    return { ok: true, data: summary };
  }

  if (msg.type === 'SYNC_OFFLINE_QUEUE') {
    if (syncInProgress) {
      return {
        ok: false,
        error: {
          code: 'ANKI_EDITOR_LOCKED',
          message: '离线队列正在同步中，请稍候完成。',
          retryable: true,
        },
      };
    }
    syncInProgress = true;
    try {
      const anki = new AnkiClient(new LegacyV6AnkiTransport(settings.ankiUrl, settings.ankiApiKey));
      const summary = await syncOfflineQueueItems(settings, {
        anki,
        queue: queueStore,
        diagnostics,
        checkMultiCardTip,
        markMultiCardTipShown,
      });
      await refreshQueueBadge();
      return { ok: true, data: summary };
    } finally {
      syncInProgress = false;
    }
  }

  if (msg.type === 'REMOVE_QUEUE_ITEM') {
    const res = await queueStore.remove([msg.payload.id]);
    await refreshQueueBadge();
    return res;
  }

  if (msg.type === 'CLEAR_QUEUE') {
    const res = await queueStore.clear();
    await refreshQueueBadge();
    return res;
  }

  return { ok: true, data: null };
}
