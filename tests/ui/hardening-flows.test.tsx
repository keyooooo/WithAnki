// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/entrypoints/sidepanel/App';
import { QueueDrawer } from '../../src/entrypoints/sidepanel/QueueDrawer';
import { shouldConsumePendingSelection } from '../../src/entrypoints/sidepanel/session-bridge';
import {
  DEFAULT_SETTINGS,
  NOTE_TYPES,
  type QueueItem,
  type RuntimeMessage,
  STORAGE_KEYS,
  type WithAnkiSettings,
} from '../../src/shared/contracts';

type StorageListener = (changes: Record<string, { newValue?: unknown }>, areaName: string) => void;

function installChromeEnv() {
  const sessionData: Record<string, unknown> = {};
  const localData: Record<string, unknown> = {};
  const listeners = new Set<StorageListener>();
  const prevChrome = (globalThis as Record<string, unknown>).chrome;

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: { id: 'ext-hardening', sendMessage: vi.fn() },
      permissions: { request: vi.fn(async () => true) },
      storage: {
        session: {
          get: vi.fn(async (keys: string | string[]) => {
            const out: Record<string, unknown> = {};
            for (const k of Array.isArray(keys) ? keys : [keys]) out[k] = sessionData[k];
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(sessionData, items);
          }),
          remove: vi.fn(async (k: string) => {
            delete sessionData[k];
          }),
        },
        local: {
          get: vi.fn(async (keys: string | string[]) => {
            const out: Record<string, unknown> = {};
            for (const k of Array.isArray(keys) ? keys : [keys]) out[k] = localData[k];
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(localData, items);
          }),
        },
        onChanged: {
          addListener: vi.fn((fn: StorageListener) => listeners.add(fn)),
          removeListener: vi.fn((fn: StorageListener) => listeners.delete(fn)),
        },
      },
    },
  });

  const emitChange = (area: 'local' | 'session', key: string, newValue: unknown) => {
    if (area === 'session') sessionData[key] = newValue;
    else localData[key] = newValue;
    for (const fn of listeners) fn({ [key]: { newValue } }, area);
  };

  const restore = () => {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value: prevChrome });
  };

  return { sessionData, localData, emitChange, restore };
}

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 8));
  }
}

describe('P0/P1 UI hardening flows: QueueDrawer, FollowupBox, import retry/mode switch, cross-surface sync & fail-closed tab guard', () => {
  let container: HTMLDivElement;
  let restoreChrome: (() => void) | null = null;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    render(null, container);
    await new Promise((r) => setTimeout(r, 25));
    container.remove();
    restoreChrome?.();
    restoreChrome = null;
  });

  it('fails closed in shouldConsumePendingSelection when floating surface cannot verify hostTabId', () => {
    const pending = {
      requestId: 1,
      tabId: 42,
      targetSurface: 'floating' as const,
      sentence: 'Test.',
      selectedText: 'Test',
      mode: 'en_study' as const,
      sourceUrl: '',
      sourceTitle: '',
      truncated: false,
      createdAt: 1,
    };
    expect(shouldConsumePendingSelection(pending, 'floating', null)).toBe(false);
    expect(shouldConsumePendingSelection(pending, 'floating', 99)).toBe(false);
    expect(shouldConsumePendingSelection(pending, 'floating', 42)).toBe(true);
  });

  it('localizes QueueDrawer statuses, disables actions while syncing, and surfaces QUEUE_SYNC_BUSY cleanly', async () => {
    const items: QueueItem[] = [
      {
        id: 'q1',
        deckName: 'WithAnki::English',
        status: 'pending',
        retryCount: 0,
        createdAt: 1,
        updatedAt: 1,
        note: {
          id: 'q1',
          modelName: NOTE_TYPES.SPEAK_CHUNK,
          label: 'off the clock',
          sentencePlainForTts: "I'm off the clock.",
          tags: [],
          fields: {},
        },
      },
      {
        id: 'q2',
        deckName: 'WithAnki::English',
        status: 'failed',
        retryCount: 1,
        lastErrorCode: 'ANKI_UNREACHABLE',
        createdAt: 2,
        updatedAt: 2,
        note: {
          id: 'q2',
          modelName: NOTE_TYPES.SPEAK_CHUNK,
          label: 'pan out',
          sentencePlainForTts: 'How did it pan out?',
          tags: [],
          fields: {},
        },
      },
    ];
    let resolveSync: ((v: unknown) => void) | undefined;
    const sendMsg = vi.fn((msg: RuntimeMessage) => {
      if (msg.type === 'SYNC_OFFLINE_QUEUE') {
        return new Promise((resolve) => {
          resolveSync = resolve;
        });
      }
      return Promise.resolve({ ok: true as const, data: null });
    });

    render(<QueueDrawer items={items} onClose={() => {}} sendMsg={sendMsg as never} />, container);
    expect(container.textContent).toContain('待同步');
    expect(container.textContent).toContain('同步失败');
    expect(container.textContent).not.toContain('pending');

    const syncBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('一键同步全部到 Anki'),
    ) as HTMLButtonElement;
    const clearBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('清空队列'),
    ) as HTMLButtonElement;
    syncBtn.click();
    await flushUi();
    // While SYNC_OFFLINE_QUEUE is in flight, sync/clear/delete controls are disabled
    expect(syncBtn.disabled).toBe(true);
    expect(clearBtn.disabled).toBe(true);
    resolveSync?.({
      ok: false as const,
      error: {
        code: 'QUEUE_SYNC_BUSY' as const,
        message: '离线队列正在同步中，请稍候完成。',
        retryable: true,
      },
    });
    await flushUi();
    expect(container.textContent).toContain('QUEUE_SYNC_BUSY');
    expect(syncBtn.disabled).toBe(false);

    // Stale 'syncing' item (> 60s old, e.g. from killed MV3 SW) must NOT deadlock controls
    const staleItems: QueueItem[] = [
      { ...items[0]!, status: 'syncing', updatedAt: Date.now() - 120_000 },
    ];
    render(
      <QueueDrawer items={staleItems} onClose={() => {}} sendMsg={sendMsg as never} />,
      container,
    );
    const staleSyncBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('一键同步全部到 Anki'),
    ) as HTMLButtonElement;
    expect(staleSyncBtn.disabled).toBe(false);
  });

  it('routes failed import retry without wiping cards, unfreezes mid-import mode switch, and isolates failed FollowupBox input', async () => {
    const env = installChromeEnv();
    restoreChrome = env.restore;

    const analyzeFn = vi.fn(async () => ({
      ok: true as const,
      data: {
        payload: {
          tr: '我下班了。',
          gr: '日常表达',
          items: [
            {
              k: 'off the clock',
              pos: 'phr.',
              m: '下班了',
              sp: [{ t: 'off the clock', n: 1 }],
              ex: '',
              spk: "I'm off the clock.",
              spkZh: '我下班了',
            },
          ],
          clz: null,
        },
        usage: { promptTokens: 100, completionTokens: 60, totalTokens: 160 },
        repaired: false,
        warnings: [],
      },
    }));

    let importAttempt = 0;
    const slowResolvers: Array<(v: unknown) => void> = [];
    const sendMessage = vi.fn((msg: RuntimeMessage) => {
      if (msg.type === 'ANKI_CHECK_LEMMAS') return Promise.resolve({ ok: true as const, data: {} });
      if (msg.type === 'DICT_LOOKUP_IPA') return Promise.resolve({ ok: true as const, data: {} });
      if (msg.type === 'IMPORT_BATCH') {
        importAttempt += 1;
        if (importAttempt === 1) {
          return Promise.resolve({
            ok: false as const,
            error: {
              code: 'ANKI_UNKNOWN_ERROR' as const,
              message: '后台通信暂时中断',
              retryable: true,
            },
          });
        }
        return new Promise((resolve) => {
          slowResolvers.push(resolve);
        });
      }
      return Promise.resolve({ ok: true as const, data: null });
    });

    const followupFn = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'LLM_RATE_LIMITED' as const, message: '请求频率超限', retryable: true },
    }));

    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          followupFn: followupFn as never,
          sendMessage: sendMessage as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );
    await flushUi();

    // Submit manual EN sentence
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = "I'm off the clock.";
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();
    const analyzeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即分析'),
    );
    analyzeBtn!.click();
    await flushUi();
    expect(analyzeFn).toHaveBeenCalledTimes(1);

    // Failed follow-up preserves user question and renders inline error without replacing study cards
    const followupInput = container.querySelector(
      'input[aria-label="输入追问内容"]',
    ) as HTMLInputElement;
    followupInput.value = '跟老板能说吗？';
    followupInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();
    const askBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '追问',
    );
    askBtn!.click();
    await flushUi();
    expect(followupInput.value).toBe('跟老板能说吗？');
    expect(container.textContent).toContain('[LLM_RATE_LIMITED]');
    expect(container.textContent).toContain('off the clock');

    // Failed import shows "重试导入" which retries IMPORT_BATCH without calling analyzeFn again
    const importBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('导入 Anki'),
    );
    importBtn!.click();
    await flushUi();
    const retryImportBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '重试导入',
    );
    expect(retryImportBtn).toBeDefined();
    retryImportBtn!.click();
    await flushUi();
    expect(analyzeFn).toHaveBeenCalledTimes(1);
    expect(importAttempt).toBe(2);
    expect(container.textContent).toContain('写入中...');

    // Switching study mode while import #2 is still in flight unfreezes CTA upon returning
    const zhTab = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[role="tab"]'),
    ).find((b) => b.textContent?.includes('中译英文'));
    const enTab = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[role="tab"]'),
    ).find((b) => b.textContent?.includes('英文挖句'));
    zhTab!.click();
    await flushUi();
    enTab!.click();
    await flushUi();
    expect(container.textContent).toContain('导入 Anki（1）');
    expect(container.textContent).not.toContain('写入中...');
    for (const r of slowResolvers) {
      r({ ok: true, data: { outcomes: [], ttsUsed: 'skipped', showMultiCardTip: false } });
    }
  });

  it('syncs cross-surface SETTINGS changes and reloads latest SESSION_SNAPSHOT on DOCK_HANDOFF', async () => {
    const env = installChromeEnv();
    restoreChrome = env.restore;
    let storedSettings: WithAnkiSettings = {
      ...DEFAULT_SETTINGS,
      apiKey: 'sk-old',
      deckName: 'OldDeck',
    };

    render(
      <App
        floating={false}
        deps={{
          sendMessage: (async () => ({ ok: true, data: {} })) as never,
          loadSettingsFn: async () => ({ ...storedSettings }),
        }}
      />,
      container,
    );
    await flushUi();
    expect(container.textContent).toContain('OldDeck');

    // External surface saves new settings -> Side Panel picks up new deckName automatically
    storedSettings = { ...storedSettings, deckName: 'SyncedDeck' };
    env.emitChange('local', STORAGE_KEYS.SETTINGS, storedSettings);
    await flushUi();
    expect(container.textContent).toContain('SyncedDeck');

    // Floating -> Side Panel DOCK_HANDOFF loads latest SESSION_SNAPSHOT into already-open Side Panel
    env.sessionData[STORAGE_KEYS.SESSION_SNAPSHOT] = {
      mode: 'en_study',
      sentence: 'Docked sentence arrives.',
      selectedText: 'Docked',
      sourceUrl: '',
      sourceTitle: '',
      truncated: false,
      enPayload: {
        tr: '停靠切换的句子到达。',
        gr: '口语',
        items: [{ k: 'arrive', pos: 'v.', m: '到达', sp: [{ t: 'arrives', n: 1 }], ex: '' }],
      },
      zhPayload: null,
      usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
      warnings: [],
    };
    env.emitChange('session', STORAGE_KEYS.DOCK_HANDOFF, { handoffId: 99, ts: Date.now() });
    await flushUi();
    expect(container.textContent).toContain('停靠切换的句子到达');

    // Switching to zh_to_en tab without a zhPayload must NOT overwrite SESSION_SNAPSHOT with mismatched mode
    const zhTab = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[role="tab"]'),
    ).find((b) => b.textContent?.includes('中译英文'));
    zhTab!.click();
    await new Promise((r) => setTimeout(r, 200));
    const storedSnap = env.sessionData[STORAGE_KEYS.SESSION_SNAPSHOT] as { mode: string };
    expect(storedSnap.mode).toBe('en_study');
  });

  it('closes Settings drawer first on Escape in floating mode and posts CLOSE only from main view', async () => {
    const env = installChromeEnv();
    restoreChrome = env.restore;
    const postMsgSpy = vi.spyOn(window, 'postMessage');

    render(
      <App
        floating
        deps={{
          sendMessage: (async (msg: RuntimeMessage) =>
            msg.type === 'GET_SENDER_TAB_ID'
              ? { ok: true, data: 7 }
              : { ok: true, data: {} }) as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );
    await flushUi();

    const settingsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('设置'),
    );
    settingsBtn!.click();
    await flushUi();
    expect(container.textContent).toContain('卡片模板体系');

    // First Escape in Settings exits back to main WITHOUT posting CLOSE
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushUi();
    expect(container.textContent).not.toContain('卡片模板体系');
    expect(postMsgSpy).not.toHaveBeenCalledWith(
      { source: 'withanki-float', type: 'CLOSE' },
      expect.anything(),
    );

    // Second Escape on main view in floating mode posts CLOSE to parent
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await flushUi();
    expect(postMsgSpy).toHaveBeenCalledWith({ source: 'withanki-float', type: 'CLOSE' }, '*');
    postMsgSpy.mockRestore();
  });
});
