// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeFloatingRect,
  computeTriggerPosition,
  FloatingWindowController,
} from '../../src/core/floating-overlay';
import { type DualStorage, loadUiPrefs, saveSettings } from '../../src/core/settings-store';
import { App } from '../../src/entrypoints/sidepanel/App';
import { DEFAULT_SETTINGS, type RuntimeMessage, STORAGE_KEYS } from '../../src/shared/contracts';

describe('Floating window overlay, Read Frog anti-collision, and UI_PREFS isolation', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it('places default "above" trigger pill strictly above selection to avoid Read Frog bottom bar', () => {
    const selectionRect = { left: 120, top: 200, right: 420, bottom: 245 };
    const viewport = { width: 1280, height: 800 };

    const pos = computeTriggerPosition(selectionRect, viewport, 'above');
    expect(pos.top + 26).toBeLessThanOrEqual(selectionRect.top);
    expect(pos.left).toBeGreaterThanOrEqual(8);
    expect(pos.left + 78).toBeLessThanOrEqual(viewport.width - 8);

    // Near top edge: still avoids Read Frog's bottom + 6px bar (either beside or >= bottom + 48px)
    const topEdgeRect = { left: 20, top: 10, right: 1240, bottom: 44 };
    const fallbackPos = computeTriggerPosition(topEdgeRect, viewport, 'above');
    expect(fallbackPos.top).toBeGreaterThanOrEqual(topEdgeRect.bottom + 48);
  });

  it('clamps floating window inside viewport on all 4 edges', () => {
    const viewport = { width: 1280, height: 760 };
    const rightEdge = computeFloatingRect(
      { left: 1050, top: 680, right: 1260, bottom: 720 },
      viewport,
    );
    expect(rightEdge.left).toBeGreaterThanOrEqual(12);
    expect(rightEdge.top).toBeGreaterThanOrEqual(12);
    expect(rightEdge.left + rightEdge.width).toBeLessThanOrEqual(viewport.width - 12);
    expect(rightEdge.top + rightEdge.height).toBeLessThanOrEqual(viewport.height - 12);
  });

  it('manages draggable/pinnable Shadow DOM floating window lifecycle, fail-closed postMessage, resize clamping, and dock action', () => {
    const origError = console.error;
    const errSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes('Iframe page loading is disabled')) return;
      origError(...args);
    });
    const onDock = vi.fn();
    const onClose = vi.fn();
    const extOrigin = 'chrome-extension://test-id';
    // Production default (requireTrustedEvents: true) rejects synthetic untrusted clicks and hides ShadowRoot
    const strictOnDock = vi.fn();
    const strictCtrl = new FloatingWindowController({
      iframeUrl: `${extOrigin}/sidepanel.html?floating=1`,
      extensionOrigin: extOrigin,
      onDockSidePanel: strictOnDock,
      onClose: vi.fn(),
    });
    const ctrl = new FloatingWindowController({
      iframeUrl: `${extOrigin}/sidepanel.html?floating=1`,
      extensionOrigin: extOrigin,
      onDockSidePanel: onDock,
      onClose,
      requireTrustedEvents: false,
    });
    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;

    try {
      strictCtrl.open(null);
      const strictHost = document.querySelector('[data-withanki-float="1"]') as HTMLDivElement;
      expect(strictHost.shadowRoot).toBeNull();
      const strictDock = strictCtrl
        .getShadowRootForTest()
        ?.querySelector('button[aria-label="切换到右侧边栏"]') as HTMLButtonElement;
      strictDock.click(); // isTrusted === false -> MUST be ignored in production default!
      expect(strictCtrl.isOpen()).toBe(true);
      expect(strictOnDock).not.toHaveBeenCalled();
      strictCtrl.destroy();

      ctrl.open({ left: 100, top: 150, right: 350, bottom: 180 });
      expect(ctrl.isOpen()).toBe(true);

      const host = document.querySelector('[data-withanki-float="1"]') as HTMLDivElement;
      expect(host).not.toBeNull();
      expect(host.shadowRoot).toBeNull();
      const shadow = ctrl.getShadowRootForTest()!;
      const iframe = shadow.querySelector('iframe') as HTMLIFrameElement;
      expect(iframe?.getAttribute('src')).toBe(`${extOrigin}/sidepanel.html?floating=1`);
      expect(iframe?.getAttribute('allow')).toContain('clipboard-write');

      // happy-dom disables iframe page loading so contentWindow is null; stub a distinct Window identity
      const fakeFrameWindow = {} as Window;
      Object.defineProperty(iframe, 'contentWindow', {
        configurable: true,
        value: fakeFrameWindow,
      });

      // Fail-closed postMessage: wrong origin OR wrong source MUST be ignored
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'withanki-float', type: 'CLOSE' },
          origin: 'https://evil.example',
          source: fakeFrameWindow,
        }),
      );
      expect(ctrl.isOpen()).toBe(true);

      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'withanki-float', type: 'CLOSE' },
          origin: extOrigin,
          source: window,
        }),
      );
      expect(ctrl.isOpen()).toBe(true);

      // Pin prevents outside click; real left-drag moves window while right-click does NOT freeze iframe
      ctrl.setPinned(true);
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      expect(ctrl.isOpen()).toBe(true);

      const winEl = shadow.querySelector('.wa-win') as HTMLDivElement;
      const bar = shadow.querySelector('.wa-bar') as HTMLDivElement;
      const beforeLeft = Number.parseFloat(winEl.style.left);

      // Right-click (button=2) on title bar must NOT initiate drag or disable iframe pointerEvents
      bar.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: 100, clientY: 100 }));
      expect(iframe.style.pointerEvents).not.toBe('none');

      // Real left-drag (button=0) moves window and restores iframe pointerEvents on pointerup
      bar.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 400, clientY: 100 }));
      expect(iframe.style.pointerEvents).toBe('none');
      bar.dispatchEvent(new PointerEvent('pointermove', { clientX: 650, clientY: 120 }));
      bar.dispatchEvent(new PointerEvent('pointerup'));
      expect(iframe.style.pointerEvents).toBe('auto');
      expect(Number.parseFloat(winEl.style.left)).not.toBe(beforeLeft);

      // Viewport shrink clamps BOTH position and responsive height
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 460 });
      window.dispatchEvent(new Event('resize'));
      expect(Number.parseFloat(winEl.style.left)).toBeLessThanOrEqual(600 - 396);
      expect(Number.parseFloat(winEl.style.height)).toBeLessThanOrEqual(Math.round(460 * 0.78));
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 760 });

      // Double-clicking the title bar resets dragged position cleanly to default right-edge anchor
      bar.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 500, clientY: 100 }));
      bar.dispatchEvent(new PointerEvent('pointermove', { clientX: 50, clientY: 100 }));
      bar.dispatchEvent(new PointerEvent('pointerup'));
      bar.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(Number.parseFloat(winEl.style.left)).toBeGreaterThan(500);

      // Valid CLOSE message from iframe while pinned is ignored
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'withanki-float', type: 'CLOSE' },
          origin: extOrigin,
          source: fakeFrameWindow,
        }),
      );
      expect(ctrl.isOpen()).toBe(true);

      // Valid CLOSE message from iframe when unpinned dismisses and calls onClose
      ctrl.setPinned(false);
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'withanki-float', type: 'CLOSE' },
          origin: extOrigin,
          source: fakeFrameWindow,
        }),
      );
      expect(ctrl.isOpen()).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);

      // Reopen (pinned state was reset on close) and click dock button
      ctrl.open(null);
      expect(ctrl.isPinned()).toBe(false);
      const dockBtn = ctrl
        .getShadowRootForTest()
        ?.querySelector('button[aria-label="切换到右侧边栏"]') as HTMLButtonElement;
      dockBtn.click();
      expect(ctrl.isOpen()).toBe(false);
      expect(onDock).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
      strictCtrl.destroy();
      ctrl.destroy();
      errSpy.mockRestore();
    }
  });

  it('mirrors only non-secret UI_PREFS on saveSettings without leaking API keys', async () => {
    const localData: Record<string, unknown> = {};
    const sessionData: Record<string, unknown> = {};
    const dual: DualStorage = {
      localGet: async (k) => ({ [k]: localData[k] }),
      localSet: async (i) => {
        Object.assign(localData, i);
      },
      sessionGet: async (k) => ({ [k]: sessionData[k] }),
      sessionSet: async (i) => {
        Object.assign(sessionData, i);
      },
    };

    await saveSettings(
      {
        ...DEFAULT_SETTINGS,
        apiKey: 'sk-top-secret-never-in-ui-prefs',
        azureTtsKey: 'az-secret',
        displayMode: 'floating',
        triggerPlacement: 'above',
        triggerRequireAlt: true,
      },
      dual,
    );

    const serializedPrefs = JSON.stringify(localData[STORAGE_KEYS.UI_PREFS]);
    expect(serializedPrefs).not.toContain('sk-top-secret');
    expect(serializedPrefs).not.toContain('az-secret');

    const loaded = await loadUiPrefs(dual.localGet);
    expect(loaded).toEqual({
      displayMode: 'floating',
      triggerPlacement: 'above',
      triggerRequireAlt: true,
    });
  });

  it('renders sticky footer CTA, collapsible long source quote, and surface/tab isolation in floating App mode', async () => {
    const sessionData: Record<string, unknown> = {
      [STORAGE_KEYS.PENDING_SELECTION]: {
        requestId: 5001,
        tabId: 42,
        targetSurface: 'floating',
        sentence:
          'This is a deliberately long English sentence that exceeds ninety-five characters so that the floating window collapses the source quote neatly by default.',
        selectedText: 'deliberately',
        mode: 'en_study',
        sourceUrl: 'https://example.com',
        sourceTitle: 'Example',
        truncated: false,
        createdAt: Date.now(),
      },
    };

    const removeSpy = vi.fn(async (k: string) => {
      delete sessionData[k];
    });

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: { id: 'ext-float-test', sendMessage: vi.fn() },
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
            remove: removeSpy,
          },
          local: {
            get: vi.fn(async () => ({})),
            set: vi.fn(async () => {}),
          },
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
    });

    const analyzeFn = vi.fn(async () => ({
      ok: true as const,
      data: {
        payload: {
          tr: '这是一个故意写得很长的英语句子。',
          gr: '主从复合句。',
          items: [
            {
              k: 'deliberately',
              pos: 'adv.',
              m: '故意地',
              sp: [{ t: 'deliberately', n: 1 }],
              ex: '',
            },
          ],
          clz: null,
        },
        usage: { promptTokens: 320, completionTokens: 110, totalTokens: 430 },
        repaired: false,
        warnings: [],
      },
    }));

    // 1) Sidepanel MUST ignore floating-targeted pending selection
    render(
      <App
        floating={false}
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: (async () => ({ ok: true, data: {} })) as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(analyzeFn).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    render(null, container);

    // 2) Floating window on a DIFFERENT tab (tabId 99 != 42) MUST also ignore it
    render(
      <App
        floating
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: (async (msg: RuntimeMessage) =>
            msg.type === 'GET_SENDER_TAB_ID'
              ? { ok: true, data: 99 }
              : { ok: true, data: {} }) as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(analyzeFn).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    render(null, container);

    // 3) Floating window on matching tabId 42 consumes it and renders sticky footer + import outcome
    render(
      <App
        floating
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: (async (msg: RuntimeMessage) => {
            if (msg.type === 'GET_SENDER_TAB_ID') return { ok: true, data: 42 };
            if (msg.type === 'IMPORT_BATCH') {
              return {
                ok: true,
                data: {
                  outcomes: [{ noteId: 'n1', label: 'deliberately', status: 'imported' }],
                  ttsUsed: 'fallback_native',
                  showMultiCardTip: false,
                },
              };
            }
            return { ok: true, data: {} };
          }) as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );

    await new Promise((r) => setTimeout(r, 80));

    expect(analyzeFn).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.shell.floating')).not.toBeNull();
    expect(container.querySelector('.sticky-footer')).not.toBeNull();
    expect(container.querySelector('.sticky-footer')?.textContent).toContain('导入 Anki（1）');
    expect(container.querySelector('.quote-text.clamped')).not.toBeNull();

    const importBtn = container.querySelector('.sticky-footer button') as HTMLButtonElement;
    importBtn.click();
    await new Promise((r) => setTimeout(r, 60));
    expect(container.querySelector('.sticky-footer')?.textContent).toContain('✓ 导入 1');
  });

  it('does not overwrite in-flight analyzing state with stale SESSION_SNAPSHOT on cold-start storage event', async () => {
    const storageListeners: Array<
      (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
    > = [];

    const sessionData: Record<string, unknown> = {
      [STORAGE_KEYS.SESSION_SNAPSHOT]: {
        mode: 'en_study',
        sentence: 'Old previous sentence that must not reappear.',
        selectedText: 'Old',
        sourceUrl: 'https://old.example',
        sourceTitle: 'Old',
        truncated: false,
        enPayload: {
          tr: '旧句子翻译。',
          gr: '旧语法。',
          items: [
            {
              k: 'previous',
              pos: 'adj.',
              m: '先前的',
              sp: [{ t: 'previous', n: 1 }],
            },
          ],
          clz: null,
        },
        zhPayload: null,
        usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
        repaired: false,
        warnings: [],
      },
    };

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: { id: 'ext-float-race', sendMessage: vi.fn() },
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

    let resolveLlm!: (val: unknown) => void;
    const llmPromise = new Promise((resolve) => {
      resolveLlm = resolve;
    });
    const analyzeFn = vi.fn(() => llmPromise);

    render(
      <App
        floating
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: (async (msg: RuntimeMessage) =>
            msg.type === 'GET_SENDER_TAB_ID'
              ? { ok: true, data: 7 }
              : { ok: true, data: {} }) as never,
          loadSettingsFn: async () => {
            await new Promise((r) => setTimeout(r, 25));
            return { ...DEFAULT_SETTINGS, apiKey: 'sk-test' };
          },
        }}
      />,
      container,
    );

    // Fire new PENDING_SELECTION mid-cold-start while settingsPromise is still settling
    await new Promise((r) => setTimeout(r, 5));
    const freshPending = {
      requestId: 9001,
      tabId: 7,
      targetSurface: 'floating',
      sentence: 'Fresh sentence arriving during cold start.',
      selectedText: 'Fresh',
      mode: 'en_study',
      sourceUrl: 'https://fresh.example',
      sourceTitle: 'Fresh',
      truncated: false,
      createdAt: Date.now(),
    };
    sessionData[STORAGE_KEYS.PENDING_SELECTION] = freshPending;
    for (const fn of storageListeners) {
      fn({ [STORAGE_KEYS.PENDING_SELECTION]: { newValue: freshPending } }, 'session');
    }

    // Wait past settingsPromise + readInitialSessionStorage while LLM is still in flight
    await new Promise((r) => setTimeout(r, 55));
    expect(container.textContent).toContain('正在单次调用大模型解析');
    expect(container.textContent).not.toContain('Old previous sentence');

    // Finish LLM response and verify fresh sentence renders
    resolveLlm({
      ok: true,
      data: {
        payload: {
          tr: '冷启动期间到达的新句子。',
          gr: '分词短语作后置定语。',
          items: [
            {
              k: 'arriving',
              pos: 'v.',
              m: '到达',
              sp: [{ t: 'arriving', n: 1 }],
            },
          ],
          clz: null,
        },
        usage: { promptTokens: 200, completionTokens: 80, totalTokens: 280 },
        repaired: false,
        warnings: [],
      },
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(container.textContent).toContain('Fresh sentence arriving during cold start.');
    expect(container.textContent).not.toContain('Old previous sentence');
  });
});
