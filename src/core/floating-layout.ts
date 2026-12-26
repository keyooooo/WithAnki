import type { TriggerPlacement } from '../shared/ui-prefs';

export interface SimpleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface FloatingLayout {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const FLOAT_WIDTH = 396;
const FLOAT_MAX_HEIGHT = 560;
const EDGE_MARGIN = 12;

// Anti-collision trigger positioning: defaults ABOVE selection so Read Frog's bottom bar is never overlapped.
export function computeTriggerPosition(
  rect: SimpleRect,
  viewport: ViewportSize,
  placement: Exclude<TriggerPlacement, 'hidden'>,
): { left: number; top: number } {
  const btnW = 78;
  const btnH = 26;
  const clampedLeft = Math.max(8, Math.min(rect.right - btnW, viewport.width - btnW - 8));

  if (placement === 'above') {
    const aboveTop = rect.top - btnH - 8;
    if (aboveTop >= 8) {
      return { left: Math.round(clampedLeft), top: Math.round(aboveTop) };
    }
    const besideLeft = rect.right + 10;
    if (besideLeft + btnW <= viewport.width - 8) {
      return { left: Math.round(besideLeft), top: Math.max(8, Math.round(rect.top)) };
    }
    return {
      left: Math.round(clampedLeft),
      top: Math.max(8, Math.min(viewport.height - btnH - 8, Math.round(rect.bottom + 48))),
    };
  }

  const belowTop = rect.bottom + 8;
  if (belowTop + btnH <= viewport.height - 8) {
    return { left: Math.round(clampedLeft), top: Math.round(belowTop) };
  }
  return {
    left: Math.round(clampedLeft),
    top: Math.max(8, Math.min(viewport.height - btnH - 8, Math.round(rect.top - btnH - 8))),
  };
}

export function clampFloatingPosition(
  pos: { left: number; top: number },
  size: { width: number; height: number },
  viewport: ViewportSize,
): { left: number; top: number } {
  const maxLeft = Math.max(EDGE_MARGIN, viewport.width - size.width - EDGE_MARGIN);
  const maxTop = Math.max(EDGE_MARGIN, viewport.height - Math.min(size.height, 120) - EDGE_MARGIN);
  return {
    left: Math.round(Math.max(EDGE_MARGIN, Math.min(pos.left, maxLeft))),
    top: Math.round(Math.max(EDGE_MARGIN, Math.min(pos.top, maxTop))),
  };
}

export function computeFloatingRect(
  anchor: SimpleRect | null,
  viewport: ViewportSize,
): FloatingLayout {
  const width = Math.min(FLOAT_WIDTH, Math.max(300, viewport.width - EDGE_MARGIN * 2));
  const height = Math.min(FLOAT_MAX_HEIGHT, Math.max(320, Math.round(viewport.height * 0.78)));

  if (!anchor) {
    return {
      left: Math.max(EDGE_MARGIN, viewport.width - width - 20),
      top: Math.max(EDGE_MARGIN, Math.round((viewport.height - height) / 2)),
      width,
      height,
    };
  }

  let left = anchor.right + 14;
  let top = anchor.top - 12;

  if (left + width > viewport.width - EDGE_MARGIN) {
    left = Math.min(
      Math.max(EDGE_MARGIN, anchor.left),
      Math.max(EDGE_MARGIN, viewport.width - width - EDGE_MARGIN),
    );
    const belowTop = anchor.bottom + 12;
    if (belowTop + height <= viewport.height - EDGE_MARGIN) {
      top = belowTop;
    } else if (anchor.top - height - 12 >= EDGE_MARGIN) {
      top = anchor.top - height - 12;
    } else {
      top = Math.max(EDGE_MARGIN, viewport.height - height - EDGE_MARGIN);
    }
  } else {
    top = Math.max(EDGE_MARGIN, Math.min(top, viewport.height - height - EDGE_MARGIN));
  }

  return {
    left: Math.round(Math.max(EDGE_MARGIN, Math.min(left, viewport.width - width - EDGE_MARGIN))),
    top: Math.round(Math.max(EDGE_MARGIN, Math.min(top, viewport.height - height - EDGE_MARGIN))),
    width,
    height,
  };
}

export const FLOAT_STYLES = `
  :host { all: initial; color-scheme: light dark; }
  @keyframes wa-pop-in {
    from { opacity: 0; transform: translateY(4px) scale(0.99); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .wa-win {
    position: fixed;
    pointer-events: auto;
    display: flex;
    flex-direction: column;
    border-radius: 12px;
    overflow: hidden;
    background: #ffffff;
    border: 1px solid rgba(15, 23, 42, 0.12);
    box-shadow: 0 20px 48px rgba(15, 23, 42, 0.20), 0 4px 14px rgba(15, 23, 42, 0.08);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans CJK SC", sans-serif;
    color: #18181b;
    animation: wa-pop-in 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  @media (prefers-reduced-motion: reduce) {
    .wa-win { animation: none; }
  }
  .wa-bar {
    height: 34px;
    flex: 0 0 34px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 6px 0 11px;
    background: #f8fafc;
    border-bottom: 1px solid rgba(15, 23, 42, 0.08);
    cursor: grab;
    user-select: none;
    touch-action: none;
  }
  .wa-bar.dragging { cursor: grabbing; }
  .wa-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .wa-dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: #2563eb;
  }
  .wa-actions { display: flex; align-items: center; gap: 2px; }
  .wa-ctl {
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: #52525b;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
    transition: background 120ms ease, color 120ms ease;
  }
  .wa-ctl:hover { background: rgba(15, 23, 42, 0.07); color: #18181b; }
  .wa-ctl:focus-visible { outline: 2px solid #2563eb; outline-offset: -2px; }
  .wa-ctl.pinned { background: #dbeafe; color: #1d4ed8; }
  .wa-ctl svg { width: 14px; height: 14px; display: block; }
  .wa-frame { flex: 1; width: 100%; height: 100%; border: 0; display: block; background: transparent; }
  @media (prefers-color-scheme: dark) {
    .wa-win {
      background: #18181b;
      border-color: #2e2e36;
      box-shadow: 0 22px 54px rgba(0, 0, 0, 0.55), 0 4px 16px rgba(0, 0, 0, 0.35);
      color: #e4e4e7;
    }
    .wa-bar { background: #1c1c21; border-bottom-color: #2c2c34; }
    .wa-ctl { color: #a1a1aa; }
    .wa-ctl:hover { background: #2c2c34; color: #f4f4f5; }
    .wa-ctl:focus-visible { outline-color: #3b82f6; }
    .wa-ctl.pinned { background: #1e3a6e; color: #93c5fd; }
  }
`;
