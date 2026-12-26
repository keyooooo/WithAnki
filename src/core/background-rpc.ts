import { NOTE_TYPES, type Result, type RuntimeMessage, STORAGE_KEYS } from '../shared/contracts';
import { AnkiClient, LegacyV6AnkiTransport } from './anki-client';
import { DiagnosticsStore } from './diagnostics';
import { lookupIpaBatch } from './dict-client';
import { runImportBatch, syncOfflineQueueItems } from './import-orchestrator';
import { OfflineQueueStore } from './queue-store';
import { loadSettings } from './settings-store';

const queueStore = new OfflineQueueStore();
const diagnostics = new DiagnosticsStore();
let syncInProgress = false;

async function checkMultiCardTip(): Promise<boolean> {
  const raw = await chrome.storage.local.get(STORAGE_KEYS.MULTI_CARD_TIP_SHOWN);
  return Boolean(raw[STORAGE_KEYS.MULTI_CARD_TIP_SHOWN]);
}

async function markMultiCardTipShown(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.MULTI_CARD_TIP_SHOWN]: true });
}

export async function refreshQueueBadge(): Promise<void> {
  const items = await queueStore.list();
  const count = items.length;
  await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
  if (count > 0) {
    await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
  }
}

export async function recoverStaleSyncingQueue(): Promise<void> {
  if (syncInProgress) return;
  await queueStore.recoverStaleSyncing();
  await refreshQueueBadge();
}

export async function setFallbackPendingBadge(): Promise<void> {
  const qCount = (await queueStore.list()).length;
  await chrome.action.setBadgeText({ text: qCount > 0 ? String(qCount) : '1' });
  await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
}

export async function handleBackgroundRpc(msg: RuntimeMessage): Promise<Result<unknown>> {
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
          code: 'QUEUE_SYNC_BUSY',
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
    if (syncInProgress) {
      return {
        ok: false,
        error: {
          code: 'QUEUE_SYNC_BUSY',
          message: '离线队列正在同步中，请稍候完成后再删除。',
          retryable: true,
        },
      };
    }
    const res = await queueStore.remove([msg.payload.id]);
    await refreshQueueBadge();
    return res;
  }

  if (msg.type === 'CLEAR_QUEUE') {
    if (syncInProgress) {
      return {
        ok: false,
        error: {
          code: 'QUEUE_SYNC_BUSY',
          message: '离线队列正在同步中，请稍候完成后再清空。',
          retryable: true,
        },
      };
    }
    const res = await queueStore.clear();
    await refreshQueueBadge();
    return res;
  }

  return { ok: true, data: null };
}
