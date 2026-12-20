// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/entrypoints/sidepanel/App';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../../src/shared/contracts';

describe('UI ergonomics: Ctrl+Enter submit, batch toggle, mode-switch handoff, and Settings dirty state', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it('submits via Ctrl+Enter, supports batch clear/select, pre-fills fresh webpage sentence on mode switch, and tracks unsaved settings', async () => {
    const sessionData: Record<string, unknown> = {};
    const storageListeners: Array<
      (changes: Record<string, { newValue?: unknown }>, areaName: string) => void
    > = [];

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: { id: 'ext-ux-test', sendMessage: vi.fn() },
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
            get: vi.fn(async () => ({})),
            set: vi.fn(async () => {}),
          },
          onChanged: {
            addListener: vi.fn((fn) => {
              storageListeners.push(fn);
            }),
            removeListener: vi.fn(),
          },
        },
      },
    });

    const analyzeFn = vi.fn(async (opts: { mode: string; text: string }) => {
      if (opts.mode === 'en_study') {
        return {
          ok: true as const,
          data: {
            payload: {
              tr: `译文:${opts.text}`,
              gr: '主谓结构',
              items: [
                { k: 'alpha', pos: 'n.', m: '甲', sp: [{ t: 'alpha', n: 1 }], ex: '' },
                { k: 'beta', pos: 'n.', m: '乙', sp: [{ t: 'beta', n: 1 }], ex: '' },
              ],
              clz: null,
            },
            usage: { promptTokens: 150, completionTokens: 60, totalTokens: 210 },
            repaired: false,
            warnings: [],
          },
        };
      }
      return {
        ok: true as const,
        data: {
          payload: {
            en: 'Natural English output.',
            alt: '',
            reg: 'neutral' as const,
            nu: '解析',
            hl: [],
          },
          usage: { promptTokens: 120, completionTokens: 50, totalTokens: 170 },
          repaired: false,
          warnings: [],
        },
      };
    });

    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: (async () => ({ ok: true, data: {} })) as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
          saveSettingsFn: async () => {},
        }}
      />,
      container,
    );
    await new Promise((r) => setTimeout(r, 40));

    // 1) Submit manual sentence A via Ctrl+Enter
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = 'Manual alpha and beta sentence A.';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
    );
    await new Promise((r) => setTimeout(r, 60));

    expect(analyzeFn).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.sticky-footer')?.textContent).toContain('导入 Anki（2）');

    // 2) Batch toggle: 清空 -> 0 selected
    const toggleAllBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === '清空',
    ) as HTMLButtonElement;
    expect(toggleAllBtn).toBeDefined();
    toggleAllBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector('.sticky-footer')?.textContent).toContain('导入 Anki（0）');

    // 3) New webpage PENDING_SELECTION B arrives after manual A; mode switch MUST pre-fill B (not stale A)
    const pendingB = {
      requestId: 7771,
      sentence: 'Webpage alpha and beta sentence B.',
      selectedText: 'alpha',
      mode: 'en_study' as const,
      sourceUrl: 'https://example.com',
      sourceTitle: 'Example',
      truncated: false,
      createdAt: Date.now(),
    };
    sessionData[STORAGE_KEYS.PENDING_SELECTION] = pendingB;
    for (const fn of storageListeners) {
      fn({ [STORAGE_KEYS.PENDING_SELECTION]: { newValue: pendingB } }, 'session');
    }
    await new Promise((r) => setTimeout(r, 60));
    expect(analyzeFn).toHaveBeenCalledTimes(2);

    const zhTab = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === '中译英文',
    ) as HTMLButtonElement;
    zhTab.click();
    await new Promise((r) => setTimeout(r, 30));
    const nextTextarea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(nextTextarea.value).toBe('Webpage alpha and beta sentence B.');

    // 4) SettingsDrawer shows dirty indicator when changed and clears it after saving
    const settingsBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === '设置',
    ) as HTMLButtonElement;
    settingsBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(container.textContent).not.toContain('未保存');

    const modelInput = container.querySelector('#wa-model') as HTMLInputElement;
    modelInput.value = 'deepseek-chat';
    modelInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toContain('未保存');

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存并申请权限'),
    ) as HTMLButtonElement;
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(container.textContent).not.toContain('未保存');
  });
});
