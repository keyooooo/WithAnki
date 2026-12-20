// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/entrypoints/sidepanel/App';
import {
  DEFAULT_SETTINGS,
  NOTE_TYPES,
  type PendingSelection,
  type RuntimeMessage,
  STORAGE_KEYS,
} from '../../src/shared/contracts';

interface FakeChromeEnv {
  sessionData: Record<string, unknown>;
  localData: Record<string, unknown>;
  triggerSessionChange: (key: string, newValue: unknown) => void;
}

function installFakeChrome(): FakeChromeEnv {
  const sessionData: Record<string, unknown> = {};
  const localData: Record<string, unknown> = {};
  const listeners: ((changes: Record<string, { newValue?: unknown }>, area: string) => void)[] = [];

  const fakeChrome = {
    runtime: {
      id: 'test-ext-id-123',
      lastError: undefined,
      sendMessage: vi.fn(),
    },
    action: {
      setBadgeText: vi.fn(async () => {}),
    },
    permissions: {
      request: vi.fn(async () => true),
    },
    storage: {
      session: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) out[k] = sessionData[k];
          return out;
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(sessionData, items);
        }),
        remove: vi.fn(async (key: string) => {
          delete sessionData[key];
        }),
      },
      local: {
        get: vi.fn(async (key: string) => ({ [key]: localData[key] })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(localData, items);
        }),
      },
      onChanged: {
        addListener: (
          fn: (changes: Record<string, { newValue?: unknown }>, area: string) => void,
        ) => {
          listeners.push(fn);
        },
        removeListener: (
          fn: (changes: Record<string, { newValue?: unknown }>, area: string) => void,
        ) => {
          const idx = listeners.indexOf(fn);
          if (idx !== -1) listeners.splice(idx, 1);
        },
      },
    },
  };

  Object.defineProperty(globalThis, 'chrome', { value: fakeChrome, configurable: true });

  return {
    sessionData,
    localData,
    triggerSessionChange(key: string, newValue: unknown) {
      sessionData[key] = newValue;
      for (const fn of [...listeners]) {
        fn({ [key]: { newValue } }, 'session');
      }
    },
  };
}

async function flushUi(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('Side Panel UI & State Machine integration', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it('consumes pre-written pendingSelection on cold start without dropping or duplicating, and runs post-LLM dedup', async () => {
    const env = installFakeChrome();
    const pending: PendingSelection = {
      requestId: 1001,
      sentence: 'We often take freedom for granted.',
      selectedText: 'granted',
      mode: 'en_study',
      sourceUrl: 'https://example.com',
      sourceTitle: 'Example',
      truncated: false,
      createdAt: Date.now(),
    };
    env.sessionData[STORAGE_KEYS.PENDING_SELECTION] = pending;

    const analyzeFn = vi.fn(async () => ({
      ok: true as const,
      data: {
        payload: {
          tr: '我们常常把自由视为理所当然。',
          gr: '固定短语 take ... for granted。',
          items: [
            {
              k: 'take ... for granted',
              pos: 'phr.',
              m: '把……视为理所当然',
              sp: [
                { t: 'take', n: 1 },
                { t: 'for granted', n: 1 },
              ],
              ex: '',
            },
          ],
          clz: null,
        },
        usage: { promptTokens: 420, completionTokens: 160, totalTokens: 580 },
        repaired: false,
        warnings: [],
      },
    }));

    const sentMessages: RuntimeMessage[] = [];
    const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
      sentMessages.push(msg);
      if (msg.type === 'ANKI_CHECK_LEMMAS') {
        return {
          ok: true as const,
          data: {
            'take ... for granted': { sameSentenceExists: false, otherSentenceExists: true },
          },
        };
      }
      if (msg.type === 'DICT_LOOKUP_IPA') return { ok: true as const, data: {} };
      return { ok: true as const, data: null };
    });

    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: sendMessage as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );

    await flushUi();

    expect(analyzeFn).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('我们常常把自由视为理所当然');
    expect(container.textContent).toContain('他句已在库（熟词僻义可勾）');
    expect(container.textContent).toContain('420入 / 160出 tok');
    expect(sentMessages.some((m) => m.type === 'ANKI_CHECK_LEMMAS')).toBe(true);
  });

  it('aborts in-flight LLM request when a newer selection arrives so stale response cannot overwrite state', async () => {
    const env = installFakeChrome();
    const signals: AbortSignal[] = [];
    let resolveFirst!: (v: unknown) => void;

    const analyzeFn = vi.fn((opts: { text: string; signal?: AbortSignal }) => {
      if (opts.signal) signals.push(opts.signal);
      if (opts.text.includes('First')) {
        return new Promise((r) => {
          resolveFirst = r;
        });
      }
      return Promise.resolve({
        ok: true as const,
        data: {
          payload: {
            tr: '第二句译文',
            gr: '第二句语法',
            items: [{ k: 'second', pos: 'adj.', m: '第二', sp: [{ t: 'Second', n: 1 }], ex: '' }],
            clz: null,
          },
          usage: { promptTokens: 300, completionTokens: 90, totalTokens: 390 },
          repaired: false,
          warnings: [],
        },
      });
    });

    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: (async () => ({ ok: true, data: {} })) as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );

    await flushUi();

    env.triggerSessionChange(STORAGE_KEYS.PENDING_SELECTION, {
      requestId: 2001,
      sentence: 'First sentence arrives.',
      selectedText: 'First',
      mode: 'en_study',
      sourceUrl: '',
      sourceTitle: '',
      truncated: false,
      createdAt: Date.now(),
    });
    await flushUi();

    env.triggerSessionChange(STORAGE_KEYS.PENDING_SELECTION, {
      requestId: 2002,
      sentence: 'Second sentence wins.',
      selectedText: 'Second',
      mode: 'en_study',
      sourceUrl: '',
      sourceTitle: '',
      truncated: false,
      createdAt: Date.now(),
    });
    await flushUi();

    expect(signals[0]?.aborted).toBe(true);
    // Resolve stale first response late — must NOT overwrite second state
    resolveFirst({
      ok: true,
      data: {
        payload: {
          tr: '过期的第一句译文',
          gr: '过期语法',
          items: [{ k: 'first', pos: 'adj.', m: '第一', sp: [{ t: 'First', n: 1 }], ex: '' }],
          clz: null,
        },
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        repaired: false,
        warnings: [],
      },
    });
    await flushUi();

    expect(container.textContent).toContain('第二句译文');
    expect(container.textContent).not.toContain('过期的第一句译文');
  });

  it('supports Chinese-to-Native-English flow with alt-expression swap and WithAnki_ZhToEn_v1 import', async () => {
    const env = installFakeChrome();
    env.sessionData[STORAGE_KEYS.PENDING_SELECTION] = {
      requestId: 3001,
      sentence: '这件事我心里一直没底。',
      selectedText: '这件事我心里一直没底。',
      mode: 'zh_to_en',
      sourceUrl: 'https://example.com/zh',
      sourceTitle: '中文笔记',
      truncated: false,
      createdAt: Date.now(),
    } satisfies PendingSelection;

    const analyzeFn = vi.fn(async () => ({
      ok: true as const,
      data: {
        payload: {
          en: "I'm still on the fence about how this will pan out.",
          alt: "I'm not quite sure how this will play out.",
          reg: 'casual',
          nu: '母语者常用 pan out 表示事情最终会怎样发展。',
          hl: [{ t: 'pan out', n: 1, m: '（事情）最终结果如何' }],
        },
        usage: { promptTokens: 350, completionTokens: 140, totalTokens: 490 },
        repaired: false,
        warnings: [],
      },
    }));

    let importedPayload: { notes: { modelName: string; sentencePlainForTts: string }[] } | null =
      null;
    const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
      if (msg.type === 'IMPORT_BATCH') {
        importedPayload = msg.payload;
        return {
          ok: true as const,
          data: {
            outcomes: msg.payload.notes.map((n) => ({
              noteId: n.id,
              label: n.label,
              status: 'imported' as const,
            })),
            ttsUsed: 'fallback_native' as const,
            showMultiCardTip: false,
          },
        };
      }
      return { ok: true as const, data: null };
    });

    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: sendMessage as never,
          loadSettingsFn: async () => ({
            ...DEFAULT_SETTINGS,
            cardMode: 'classic',
            apiKey: 'sk-test',
          }),
        }}
      />,
      container,
    );

    await flushUi();
    expect(container.textContent).toContain('这件事我心里一直没底');
    expect(container.textContent).toContain('中译地道英文主卡');

    // Click swap button to switch to alt expression
    const swapBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('切换替换表达'),
    );
    expect(swapBtn).toBeDefined();
    swapBtn!.click();
    await flushUi();

    const importBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('导入 Anki'),
    );
    expect(importBtn).toBeDefined();
    importBtn!.click();
    await flushUi();

    expect(importedPayload).not.toBeNull();
    expect(importedPayload!.notes[0]!.modelName).toBe(NOTE_TYPES.ZH_TO_EN);
    expect(importedPayload!.notes[0]!.sentencePlainForTts).toContain('play out');
    expect(container.textContent).toContain('已导入');
  });

  it('switches LLM presets in SettingsDrawer and shows Ollama OLLAMA_ORIGINS helper + Linux TTS warning', async () => {
    installFakeChrome();
    render(
      <App
        deps={{
          sendMessage: (async () => ({ ok: true, data: null })) as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS }),
        }}
      />,
      container,
    );
    await flushUi();

    const settingsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('设置'),
    );
    expect(settingsBtn).toBeDefined();
    settingsBtn!.click();
    await flushUi();

    // Linux TTS guidance appears when Azure Key is empty
    expect(container.textContent).toContain('391644525');

    const presetSelect = container.querySelector('#wa-preset') as HTMLSelectElement;
    expect(presetSelect).not.toBeNull();
    presetSelect.value = 'ollama';
    presetSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await flushUi();

    expect(container.textContent).toContain('OLLAMA_ORIGINS="chrome-extension://test-ext-id-123"');
    const baseUrlInput = container.querySelector('#wa-baseurl') as HTMLInputElement;
    expect(baseUrlInput.value).toBe('http://localhost:11434/v1');
    expect(container.querySelector('#wa-anki-key')).not.toBeNull();

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存并申请权限'),
    );
    expect(saveBtn).toBeDefined();
    saveBtn!.click();
    await flushUi();
    expect(chrome.permissions.request).toHaveBeenCalled();
  });

  it('runs production default loadSettings path without self-aborting and waits for slow settings on cold-start event', async () => {
    const env = installFakeChrome();
    env.localData[STORAGE_KEYS.SETTINGS] = { ...DEFAULT_SETTINGS, apiKey: 'sk-delayed-loaded' };

    // Simulate slow disk read on chrome.storage.local.get
    const origLocalGet = chrome.storage.local.get;
    (chrome.storage.local as { get: unknown }).get = vi.fn(async (key: string) => {
      await new Promise((r) => setTimeout(r, 35));
      return (origLocalGet as (k: string) => Promise<Record<string, unknown>>)(key);
    });

    let seenApiKey = '';
    let wasAborted = false;
    const analyzeFn = vi.fn(
      async (opts: { settings: { apiKey: string }; signal?: AbortSignal }) => {
        seenApiKey = opts.settings.apiKey;
        await new Promise((r) => setTimeout(r, 25));
        wasAborted = Boolean(opts.signal?.aborted);
        return {
          ok: true as const,
          data: {
            payload: {
              tr: '生产默认加载成功。',
              gr: '完整通过',
              items: [{ k: 'works', pos: 'v.', m: '正常运行', sp: [{ t: 'works', n: 1 }], ex: '' }],
              clz: null,
            },
            usage: { promptTokens: 200, completionTokens: 80, totalTokens: 280 },
            repaired: false,
            warnings: [],
          },
        };
      },
    );

    // IMPORTANT: Do NOT pass loadSettingsFn — exercise the real production default path!
    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: (async () => ({ ok: true, data: {} })) as never,
        }}
      />,
      container,
    );

    // Fire PENDING_SELECTION immediately BEFORE slow local.get(SETTINGS) completes
    env.triggerSessionChange(STORAGE_KEYS.PENDING_SELECTION, {
      requestId: 9001,
      sentence: 'This path works reliably.',
      selectedText: 'works',
      mode: 'en_study',
      sourceUrl: '',
      sourceTitle: '',
      truncated: false,
      createdAt: Date.now(),
    });

    await new Promise((r) => setTimeout(r, 150));

    expect(analyzeFn).toHaveBeenCalledTimes(1);
    expect(seenApiKey).toBe('sk-delayed-loaded');
    expect(wasAborted).toBe(false);
    expect(container.textContent).toContain('生产默认加载成功');
  });

  it('edits the correct item when an earlier vocab item failed span compilation', async () => {
    const env = installFakeChrome();
    env.sessionData[STORAGE_KEYS.PENDING_SELECTION] = {
      requestId: 9101,
      sentence: 'Her resilience inspired us.',
      selectedText: 'resilience',
      mode: 'en_study',
      sourceUrl: '',
      sourceTitle: '',
      truncated: false,
      createdAt: Date.now(),
    } satisfies PendingSelection;

    const analyzeFn = vi.fn(async () => ({
      ok: true as const,
      data: {
        payload: {
          tr: '她的韧性激励了我们。',
          gr: '主谓宾。',
          items: [
            { k: 'missing', pos: 'n.', m: '错位干扰项', sp: [{ t: 'ghost', n: 1 }], ex: '' },
            {
              k: 'resilience',
              pos: 'n.',
              m: '韧性',
              sp: [{ t: 'resilience', n: 1 }],
              ex: '好词',
            },
          ],
          clz: null,
        },
        usage: { promptTokens: 200, completionTokens: 80, totalTokens: 280 },
        repaired: true,
        warnings: [
          { code: 'SPAN_MATCH_FAILED' as const, message: 'ghost missing', retryable: true },
        ],
      },
    }));

    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: (async () => ({ ok: true, data: {} })) as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );

    await flushUi();
    const input = container.querySelector(
      'input[aria-label="释义 resilience"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.value).toBe('韧性');

    input.value = '恢复力与韧性';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();
    expect(container.textContent).toContain('恢复力与韧性');
  });

  it('uses newly saved API key for subsequent webpage PENDING_SELECTION without reopening Side Panel', async () => {
    const env = installFakeChrome();
    let seenApiKey = '';
    const analyzeFn = vi.fn(async (opts: { settings: { apiKey: string } }) => {
      seenApiKey = opts.settings.apiKey;
      return {
        ok: true as const,
        data: {
          payload: {
            tr: '保存新密钥后立刻生效。',
            gr: '主谓。',
            items: [{ k: 'fresh', pos: 'adj.', m: '新的', sp: [{ t: 'fresh', n: 1 }], ex: '' }],
            clz: null,
          },
          usage: { promptTokens: 180, completionTokens: 70, totalTokens: 250 },
          repaired: false,
          warnings: [],
        },
      };
    });

    // Mount initially with empty API key (first-time user)
    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: (async () => ({ ok: true, data: {} })) as never,
        }}
      />,
      container,
    );
    await flushUi();

    // Open Settings, enter new API key, and click Save
    const settingsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('设置'),
    );
    settingsBtn!.click();
    await flushUi();

    const keyInput = container.querySelector('#wa-apikey') as HTMLInputElement;
    keyInput.value = 'sk-brand-new-key';
    keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi();

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存并申请权限'),
    );
    saveBtn!.click();
    await flushUi();

    // Trigger webpage selection without remounting Side Panel
    env.triggerSessionChange(STORAGE_KEYS.PENDING_SELECTION, {
      requestId: 9901,
      sentence: 'This uses a fresh key.',
      selectedText: 'fresh',
      mode: 'en_study',
      sourceUrl: '',
      sourceTitle: '',
      truncated: false,
      createdAt: Date.now(),
    });
    await flushUi();

    expect(analyzeFn).toHaveBeenCalledTimes(1);
    expect(seenApiKey).toBe('sk-brand-new-key');
  });
});
