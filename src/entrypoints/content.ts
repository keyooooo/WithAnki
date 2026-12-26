import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  computeTriggerPosition,
  FloatingWindowController,
  type SimpleRect,
} from '../core/floating-overlay';
import {
  clampSelectionLength,
  detectStudyMode,
  extractSentenceAroundSelection,
  normalizeTypography,
} from '../core/sentence';
import type { PendingSelection, Result, RuntimeMessage } from '../shared/contracts';
import {
  DEFAULT_UI_PREFS,
  loadUiPrefs,
  sanitizeUiPrefs,
  UI_PREFS_STORAGE_KEY,
  type UiPrefs,
} from '../shared/ui-prefs';

const BLOCK_SELECTOR =
  'p, li, td, th, dd, dt, blockquote, figcaption, article, section, div, h1, h2, h3, h4, h5, h6';

type SelectionSnapshot = Omit<PendingSelection, 'requestId' | 'createdAt'>;

export function getRangeOffsetsInContainer(
  container: Element,
  range: Range,
): { start: number; end: number } | null {
  try {
    const pre = document.createRange();
    pre.selectNodeContents(container);
    pre.setEnd(range.startContainer, range.startOffset);
    const start = pre.toString().length;

    const full = document.createRange();
    full.selectNodeContents(container);
    full.setEnd(range.endContainer, range.endOffset);
    const end = full.toString().length;

    if (start < 0 || end < start) return null;
    return { start, end };
  } catch {
    return null;
  }
}

export function captureSelectionFromWindow(win: Window = window): SelectionSnapshot | null {
  const sel = win.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const rawSelected = normalizeTypography(sel.toString());
  if (rawSelected.length < 2) return null;

  const range = sel.getRangeAt(0);
  const anchorEl =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement;
  const block = anchorEl?.closest(BLOCK_SELECTOR);
  const blockText = block?.textContent ?? '';

  let sentence = rawSelected;
  if (block && blockText && blockText.length <= 8000) {
    const offsets = getRangeOffsetsInContainer(block, range);
    if (offsets) {
      const expanded = extractSentenceAroundSelection(blockText, offsets.start, offsets.end);
      if (expanded.length >= rawSelected.length) {
        sentence = expanded;
      }
    }
  }

  const clamped = clampSelectionLength(sentence, rawSelected);
  if (!clamped.text) return null;

  return {
    sentence: clamped.text,
    selectedText: rawSelected.slice(0, 120),
    mode: detectStudyMode(clamped.text),
    sourceUrl: win.location.href,
    sourceTitle: win.document.title || win.location.hostname,
    truncated: clamped.truncated,
  };
}

function safeSendMessage(msg: RuntimeMessage, callback?: (res?: Result<unknown>) => void): boolean {
  try {
    chrome.runtime.sendMessage(msg, (res?: Result<unknown>) => {
      const err = chrome.runtime.lastError;
      if (callback) {
        callback(
          err
            ? {
                ok: false,
                error: {
                  code: 'SIDE_PANEL_GESTURE_REQUIRED',
                  message: err.message ?? 'Extension unavailable',
                  retryable: false,
                },
              }
            : res,
        );
      }
    });
    return true;
  } catch {
    return false;
  }
}

function readSelectionRect(): SimpleRect | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  main() {
    const isTopFrame = window === window.top;
    let uiPrefs: UiPrefs = { ...DEFAULT_UI_PREFS };
    let latestSnapshot: SelectionSnapshot | null = null;
    let latestRect: SimpleRect | null = null;
    let latestAnchorNode: Node | null = null;
    let lastPinnedFingerprint: string | null = null;
    let buttonVisible = false;
    let host: HTMLDivElement | null = null;
    let button: HTMLButtonElement | null = null;
    let toast: HTMLDivElement | null = null;
    let toastTimer: number | null = null;
    let debounceTimer: number | null = null;

    // Clear any stale cached selection from a prior navigation on top-frame load.
    if (isTopFrame) {
      safeSendMessage({ type: 'CLEAR_ACTIVE_SELECTION' });
    }

    // Only read non-secret UI prefs; content script never reads SETTINGS or API keys.
    void loadUiPrefs()
      .then((loaded) => {
        uiPrefs = loaded;
      })
      .catch(() => {});
    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        const uiChange = changes[UI_PREFS_STORAGE_KEY];
        if (area === 'local' && uiChange?.newValue) {
          uiPrefs = sanitizeUiPrefs(uiChange.newValue);
          if (uiPrefs.triggerPlacement === 'hidden') hideButton();
        }
      });
    }

    const floatingWindow = isTopFrame
      ? new FloatingWindowController({
          iframeUrl: `${chrome.runtime.getURL('sidepanel.html')}?floating=1`,
          extensionOrigin: chrome.runtime?.id
            ? `chrome-extension://${chrome.runtime.id}`
            : undefined,
          onClose: () => {
            lastPinnedFingerprint = null;
          },
          onDockSidePanel: () => {
            safeSendMessage({ type: 'OPEN_SIDEPANEL_FROM_FLOAT' }, (res) => {
              if (res && !res.ok && res.error.code === 'SIDE_PANEL_GESTURE_REQUIRED') {
                showToast('请点击右上角 WithAnki 图标在侧边栏打开。');
              }
            });
          },
        })
      : null;

    if (isTopFrame && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
        if (msg.type === 'OPEN_FLOATING_WINDOW') {
          hideButton();
          const hasExplicitAnchor = Boolean(msg.payload && 'anchor' in msg.payload);
          const anchor = hasExplicitAnchor
            ? (msg.payload?.anchor ?? null)
            : (readSelectionRect() ?? latestRect);
          if (!hasExplicitAnchor) {
            const liveSnap = captureSelectionFromWindow(window) ?? latestSnapshot;
            if (liveSnap) {
              lastPinnedFingerprint = `${liveSnap.sentence}\0${liveSnap.selectedText}`;
            }
          }
          floatingWindow?.open(anchor);
          sendResponse({ ok: true, data: null });
          return false;
        }
        return false;
      });
    }

    function ensureUi(): void {
      if (host?.isConnected) return;
      host = document.createElement('div');
      host.setAttribute('data-withanki-host', '1');
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
      const shadow = host.attachShadow({ mode: 'closed' });

      const style = document.createElement('style');
      style.textContent = `
        :host { all: initial; color-scheme: light dark; }
        .wa-btn {
          position: fixed;
          pointer-events: auto;
          display: none;
          align-items: center;
          gap: 5px;
          height: 26px;
          padding: 0 9px;
          border-radius: 7px;
          border: 1px solid rgba(99, 102, 241, 0.55);
          background: rgba(24, 24, 27, 0.92);
          color: #f4f4f5;
          font: 600 11.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
          backdrop-filter: blur(8px);
          cursor: pointer;
          user-select: none;
          transition: background 120ms ease, transform 120ms ease;
        }
        .wa-btn:hover { background: #2563eb; border-color: #3b82f6; transform: translateY(-1px); }
        .wa-btn-dot {
          width: 6px;
          height: 6px;
          border-radius: 999px;
          background: #60a5fa;
        }
        .wa-toast {
          position: fixed;
          right: 16px;
          bottom: 16px;
          pointer-events: none;
          display: none;
          max-width: 300px;
          padding: 10px 12px;
          border-radius: 8px;
          background: #18181b;
          border: 1px solid #2e2e34;
          color: #f4f4f5;
          font: 500 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          box-shadow: 0 8px 20px rgba(0, 0, 0, 0.35);
        }
      `;

      button = document.createElement('button');
      button.type = 'button';
      button.className = 'wa-btn';
      button.title = '用 WithAnki 解析选句并制卡 (Alt+A)';
      const dot = document.createElement('span');
      dot.className = 'wa-btn-dot';
      const text = document.createElement('span');
      text.textContent = 'Anki';
      button.append(dot, text);

      button.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      button.addEventListener('click', (e) => {
        if (!e.isTrusted) return;
        e.preventDefault();
        e.stopPropagation();
        if (!latestSnapshot) return;
        const anchorRect = latestRect;
        hideButton();

        // Top frame checks its own protocol; subframes (e.g. about:srcdoc) let background check sender.tab.url.
        const canUseFloating = !isTopFrame || /^https?:$/i.test(window.location.protocol);
        const useFloating = uiPrefs.displayMode === 'floating' && canUseFloating;
        if (useFloating && isTopFrame) {
          lastPinnedFingerprint = `${latestSnapshot.sentence}\0${latestSnapshot.selectedText}`;
          floatingWindow?.open(anchorRect);
        }

        const sent = safeSendMessage(
          {
            type: 'SELECTION_TRIGGER',
            payload: latestSnapshot,
            displayMode: useFloating ? 'floating' : 'sidepanel',
            fromSubFrame: !isTopFrame,
          },
          (res) => {
            if (res && !res.ok && res.error.code === 'SIDE_PANEL_GESTURE_REQUIRED') {
              showToast('已抓取句子，请点击浏览器右上角 WithAnki 图标打开。');
            }
          },
        );
        if (!sent) showToast('扩展已更新，请刷新当前页面后重试。');
      });

      toast = document.createElement('div');
      toast.className = 'wa-toast';
      shadow.append(style, button, toast);
      (document.body ?? document.documentElement).appendChild(host);
    }

    function showToast(text: string): void {
      ensureUi();
      if (!toast) return;
      toast.textContent = text;
      toast.style.display = 'block';
      if (toastTimer !== null) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => {
        if (toast) toast.style.display = 'none';
      }, 2800);
    }

    function hideButton(): void {
      if (!buttonVisible) return;
      buttonVisible = false;
      if (button) button.style.display = 'none';
    }

    function positionButtonFromRect(rect: SimpleRect): void {
      if (uiPrefs.triggerPlacement === 'hidden') return;
      ensureUi();
      if (!button) return;
      const pos = computeTriggerPosition(
        rect,
        { width: window.innerWidth, height: window.innerHeight },
        uiPrefs.triggerPlacement,
      );
      button.style.left = `${pos.left}px`;
      button.style.top = `${pos.top}px`;
      button.style.display = 'inline-flex';
      buttonVisible = true;
    }

    function scheduleSelectionCapture(altHeld: boolean): void {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        const snap = captureSelectionFromWindow(window);
        if (!snap) {
          if (latestSnapshot) {
            latestSnapshot = null;
            latestRect = null;
            latestAnchorNode = null;
            lastPinnedFingerprint = null;
            safeSendMessage({ type: 'CLEAR_ACTIVE_SELECTION' });
          }
          hideButton();
          return;
        }
        latestSnapshot = snap;
        latestRect = readSelectionRect();
        latestAnchorNode = window.getSelection()?.anchorNode ?? null;
        safeSendMessage({ type: 'CACHE_ACTIVE_SELECTION', payload: snap });

        // If floating window is pinned open, auto-refresh on NEW selections only (prevent duplicate LLM burn).
        if (
          uiPrefs.displayMode === 'floating' &&
          isTopFrame &&
          floatingWindow?.isOpen() &&
          floatingWindow.isPinned()
        ) {
          hideButton();
          const fingerprint = `${snap.sentence}\0${snap.selectedText}`;
          if (fingerprint !== lastPinnedFingerprint) {
            lastPinnedFingerprint = fingerprint;
            safeSendMessage({
              type: 'SELECTION_TRIGGER',
              payload: snap,
              displayMode: 'floating',
              fromSubFrame: false,
            });
          }
          return;
        }

        if (uiPrefs.triggerRequireAlt && !altHeld) {
          hideButton();
          return;
        }
        if (latestRect) {
          positionButtonFromRect(latestRect);
        }
      }, 45);
    }

    document.addEventListener('mouseup', (e) => {
      if (!e.isTrusted) return;
      if (host && e.target === host) return;
      const path = e.composedPath?.() ?? [];
      if (
        path.some((n) => n instanceof HTMLElement && n.getAttribute('data-withanki-float') === '1')
      ) {
        return;
      }
      scheduleSelectionCapture(e.altKey);
    });

    document.addEventListener('keyup', (e) => {
      if (!e.isTrusted) return;
      if (e.key === 'Shift' || e.key.startsWith('Arrow')) {
        scheduleSelectionCapture(e.altKey);
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (host && e.target === host) return;
      hideButton();
    });

    // Dismiss floating trigger pill only when the viewport or an ancestor of the selection scrolls.
    window.addEventListener(
      'scroll',
      (e) => {
        if (!buttonVisible) return;
        const t = e.target;
        if (
          t === document ||
          t === window ||
          t === document.documentElement ||
          t === document.body ||
          (t instanceof Node && latestAnchorNode !== null && t.contains(latestAnchorNode))
        ) {
          hideButton();
        }
      },
      { passive: true, capture: true },
    );
  },
});
