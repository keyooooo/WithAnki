import {
  type CompiledNote,
  type ErrorCode,
  LIMITS,
  type QueueItem,
  type QueueItemStatus,
  type Result,
  STORAGE_KEYS,
} from '../shared/contracts';

export interface LocalStorageLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

function getDefaultLocalStorage(): LocalStorageLike | null {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return {
      get: (key) => chrome.storage.local.get(key),
      set: (items) => chrome.storage.local.set(items),
    };
  }
  return null;
}

export class OfflineQueueStore {
  private readonly storage: LocalStorageLike | null;
  private memory: QueueItem[] = [];
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(storage?: LocalStorageLike | null) {
    this.storage = storage === undefined ? getDefaultLocalStorage() : storage;
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async list(): Promise<QueueItem[]> {
    if (this.storage) {
      const raw = await this.storage.get(STORAGE_KEYS.OFFLINE_QUEUE);
      const arr = raw[STORAGE_KEYS.OFFLINE_QUEUE];
      return Array.isArray(arr) ? (arr as QueueItem[]) : [];
    }
    return [...this.memory];
  }

  private async save(items: QueueItem[]): Promise<void> {
    if (this.storage) {
      await this.storage.set({ [STORAGE_KEYS.OFFLINE_QUEUE]: items });
    } else {
      this.memory = items;
    }
  }

  enqueue(deckName: string, notes: readonly CompiledNote[]): Promise<Result<QueueItem[]>> {
    return this.runSerialized(async () => {
      try {
        const current = await this.list();
        const existingDeckKeys = new Set(
          current.map((item) => `${item.deckName}\0${item.note.id}`),
        );
        const existingIds = new Set(current.map((item) => item.id));
        const now = Date.now();
        const added: QueueItem[] = [];

        for (const note of notes) {
          const deckNoteKey = `${deckName}\0${note.id}`;
          if (existingDeckKeys.has(deckNoteKey)) continue;
          // Strip audio fields so offline queue strictly holds lightweight text cards only.
          const cleanFields = { ...note.fields };
          for (const audioKey of ['AudioSentence', 'AudioContext', 'AudioSpoken']) {
            if (audioKey in cleanFields) cleanFields[audioKey] = '';
          }
          const queueId = existingIds.has(note.id) ? `${deckName}::${note.id}` : note.id;
          const item: QueueItem = {
            id: queueId,
            deckName,
            note: { ...note, fields: cleanFields },
            status: 'pending',
            retryCount: 0,
            createdAt: now,
            updatedAt: now,
          };
          existingDeckKeys.add(deckNoteKey);
          existingIds.add(item.id);
          added.push(item);
        }

        const merged = [...current, ...added].slice(-LIMITS.MAX_QUEUE_ITEMS);
        await this.save(merged);
        return { ok: true, data: added };
      } catch (err) {
        return {
          ok: false,
          error: {
            code: 'QUEUE_STORAGE_ERROR',
            message: '写入离线队列失败。',
            retryable: true,
            detail: err instanceof Error ? err.message : String(err),
          },
        };
      }
    });
  }

  updateStatus(id: string, status: QueueItemStatus, errorCode?: ErrorCode): Promise<Result<void>> {
    return this.runSerialized(async () => {
      try {
        const current = await this.list();
        const now = Date.now();
        const next = current.map((item) => {
          if (item.id !== id) return item;
          return {
            ...item,
            status,
            retryCount: status === 'failed' ? item.retryCount + 1 : item.retryCount,
            lastErrorCode: errorCode,
            updatedAt: now,
          };
        });
        await this.save(next);
        return { ok: true, data: undefined };
      } catch (err) {
        return {
          ok: false,
          error: {
            code: 'QUEUE_STORAGE_ERROR',
            message: '更新离线队列状态失败。',
            retryable: true,
            detail: err instanceof Error ? err.message : String(err),
          },
        };
      }
    });
  }

  remove(ids: readonly string[]): Promise<Result<void>> {
    return this.runSerialized(async () => {
      try {
        const removeSet = new Set(ids);
        const current = await this.list();
        await this.save(current.filter((i) => !removeSet.has(i.id)));
        return { ok: true, data: undefined };
      } catch (err) {
        return {
          ok: false,
          error: {
            code: 'QUEUE_STORAGE_ERROR',
            message: '移除队列条目失败。',
            retryable: true,
            detail: err instanceof Error ? err.message : String(err),
          },
        };
      }
    });
  }

  recoverStaleSyncing(): Promise<Result<number>> {
    return this.runSerialized(async () => {
      try {
        const current = await this.list();
        let recovered = 0;
        const now = Date.now();
        const next = current.map((item) => {
          if (item.status !== 'syncing') return item;
          recovered += 1;
          return { ...item, status: 'pending' as const, updatedAt: now };
        });
        if (recovered > 0) {
          await this.save(next);
        }
        return { ok: true, data: recovered };
      } catch (err) {
        return {
          ok: false,
          error: {
            code: 'QUEUE_STORAGE_ERROR',
            message: '恢复离线队列状态失败。',
            retryable: true,
            detail: err instanceof Error ? err.message : String(err),
          },
        };
      }
    });
  }

  clear(): Promise<Result<void>> {
    return this.runSerialized(async () => {
      try {
        await this.save([]);
        return { ok: true, data: undefined };
      } catch (err) {
        return {
          ok: false,
          error: {
            code: 'QUEUE_STORAGE_ERROR',
            message: '清空离线队列失败。',
            retryable: true,
            detail: err instanceof Error ? err.message : String(err),
          },
        };
      }
    });
  }
}
