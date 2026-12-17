import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  clampSelectionLength,
  detectStudyMode,
  extractSentenceAroundSelection,
  normalizeTypography,
} from '../core/sentence';
import type { PendingSelection, Result, RuntimeMessage } from '../shared/contracts';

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

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  main() {
    let latestSnapshot: SelectionSnapshot | null = null;
    let host: HTMLDivElement | null = null;
    let button: HTMLButtonElement | null = null;
    let toast: HTMLDivElement | null = null;
    let toastTimer: number | null = null;
    let debounceTimer: number | null = null;

    function ensureUi(): void {
      if (host?.isConnected) return;
      host = document.createElement('div');
      host.setAttribute('data-withanki-host', '1');
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
      const shadow = host.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = `
        .wa-btn {
          position: fixed;
          pointer-events: auto;
          display: none;
          align-items: center;
          gap: 5px;
          padding: 5px 10px;
          border-radius: 999px;
          border: 1px solid #1d4ed8;
          background: #2563eb;
          color: #ffffff;
          font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          box-shadow: 0 4px 12px rgba(15, 23, 42, 0.22);
          cursor: pointer;
          user-select: none;
        }
        .wa-btn:hover { background: #1d4ed8; }
        .wa-toast {
          position: fixed;
          right: 16px;
          bottom: 16px;
          pointer-events: none;
          display: none;
          max-width: 300px;
          padding: 10px 12px;
          border-radius: 8px;
          background: #0f172a;
          color: #f8fafc;
          font: 500 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          box-shadow: 0 8px 20px rgba(15, 23, 42, 0.3);
        }
      `;

      button = document.createElement('button');
      button.type = 'button';
      button.className = 'wa-btn';
      button.textContent = 'WithAnki';
      button.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      button.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!latestSnapshot) return;
        hideButton();
        const sent = safeSendMessage(
          { type: 'SELECTION_TRIGGER', payload: latestSnapshot },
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
      if (button) button.style.display = 'none';
    }

    function positionButtonFromSelection(): void {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      ensureUi();
      if (!button) return;
      const btnW = 86;
      const btnH = 28;
      const left = Math.max(8, Math.min(rect.right - btnW / 2, window.innerWidth - btnW - 8));
      const top =
        rect.bottom + btnH + 10 <= window.innerHeight
          ? rect.bottom + 6
          : Math.max(8, rect.top - btnH - 6);
      button.style.left = `${Math.round(left)}px`;
      button.style.top = `${Math.round(top)}px`;
      button.style.display = 'inline-flex';
    }

    function scheduleSelectionCapture(): void {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        const snap = captureSelectionFromWindow(window);
        if (!snap) {
          if (latestSnapshot) {
            latestSnapshot = null;
            safeSendMessage({ type: 'CLEAR_ACTIVE_SELECTION' });
          }
          hideButton();
          return;
        }
        latestSnapshot = snap;
        positionButtonFromSelection();
        safeSendMessage({ type: 'CACHE_ACTIVE_SELECTION', payload: snap });
      }, 45);
    }

    document.addEventListener('mouseup', (e) => {
      if (host && e.target === host) return;
      scheduleSelectionCapture();
    });

    document.addEventListener('keyup', (e) => {
      if (e.key === 'Shift' || e.key.startsWith('Arrow')) {
        scheduleSelectionCapture();
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (host && e.target === host) return;
      hideButton();
    });
  },
});
