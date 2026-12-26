import {
  clampFloatingPosition,
  computeFloatingRect,
  FLOAT_STYLES,
  FLOAT_WIDTH,
  type FloatingLayout,
  type SimpleRect,
} from './floating-layout';

export {
  clampFloatingPosition,
  computeFloatingRect,
  computeTriggerPosition,
  type FloatingLayout,
  type SimpleRect,
  type ViewportSize,
} from './floating-layout';

const SVG_NS = 'http://www.w3.org/2000/svg';

function createChromeIcon(doc: Document, paths: readonly string[]): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = doc.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

export interface FloatingControllerOptions {
  iframeUrl: string;
  extensionOrigin?: string;
  onDockSidePanel: () => void;
  onClose?: () => void;
  /** Require real user events (`e.isTrusted`); defaults to true in production. */
  requireTrustedEvents?: boolean;
  doc?: Document;
  win?: Window;
}

export class FloatingWindowController {
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private winEl: HTMLDivElement | null = null;
  private iframeEl: HTMLIFrameElement | null = null;
  private pinBtn: HTMLButtonElement | null = null;
  private pinned = false;
  private currentPos: { left: number; top: number } | null = null;
  private readonly doc: Document;
  private readonly win: Window;
  private readonly allowedOrigins: Set<string>;
  private readonly requireTrusted: boolean;

  constructor(private readonly opts: FloatingControllerOptions) {
    this.doc = opts.doc ?? document;
    this.win = opts.win ?? window;
    this.requireTrusted = opts.requireTrustedEvents ?? true;
    this.allowedOrigins = new Set<string>();
    try {
      const parsed = new URL(opts.iframeUrl).origin;
      if (parsed && parsed !== 'null') this.allowedOrigins.add(parsed);
    } catch {
      // ignore invalid URL; fail-closed in handleWindowMessage
    }
    if (opts.extensionOrigin) {
      this.allowedOrigins.add(opts.extensionOrigin);
    }
    this.win.addEventListener('message', this.handleWindowMessage);
    this.win.addEventListener('resize', this.handleWindowResize);
    this.doc.addEventListener('mousedown', this.handleOutsideMouseDown, true);
    this.doc.addEventListener('keydown', this.handleKeyDown, true);
  }

  isOpen(): boolean {
    return Boolean(this.host?.isConnected);
  }

  isPinned(): boolean {
    return this.pinned;
  }

  /** Test-only handle to the closed ShadowRoot (never exposed to webpage Main World). */
  getShadowRootForTest(): ShadowRoot | null {
    return this.shadow;
  }

  setPinned(next: boolean): void {
    this.pinned = next;
    if (this.pinBtn) {
      this.pinBtn.classList.toggle('pinned', next);
      this.pinBtn.title = next ? '取消固定（点击外部关闭）' : '固定悬浮窗（点击外部不关闭）';
      this.pinBtn.setAttribute('aria-pressed', String(next));
    }
  }

  open(anchor: SimpleRect | null): void {
    const viewport = { width: this.win.innerWidth, height: this.win.innerHeight };
    const layout = computeFloatingRect(anchor, viewport);

    if (this.host?.isConnected && this.winEl) {
      if (this.pinned && this.currentPos) {
        const clamped = clampFloatingPosition(this.currentPos, layout, viewport);
        this.applyRect({ ...layout, ...clamped });
      } else {
        this.applyRect(layout);
      }
      return;
    }

    const host = this.doc.createElement('div');
    host.setAttribute('data-withanki-float', '1');
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = this.doc.createElement('style');
    style.textContent = FLOAT_STYLES;

    const winEl = this.doc.createElement('div');
    winEl.className = 'wa-win';

    const bar = this.doc.createElement('div');
    bar.className = 'wa-bar';
    bar.title = '拖动移动悬浮窗（双击复位）';
    bar.addEventListener('dblclick', (e) => {
      if (this.requireTrusted && !e.isTrusted) return;
      if (e.target instanceof Element && e.target.closest('button')) return;
      const vp = { width: this.win.innerWidth, height: this.win.innerHeight };
      this.applyRect(computeFloatingRect(null, vp));
    });

    const title = this.doc.createElement('div');
    title.className = 'wa-title';
    const dot = this.doc.createElement('span');
    dot.className = 'wa-dot';
    const label = this.doc.createElement('span');
    label.textContent = 'WithAnki';
    title.append(dot, label);

    const actions = this.doc.createElement('div');
    actions.className = 'wa-actions';

    const pinBtn = this.doc.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = 'wa-ctl';
    pinBtn.appendChild(
      createChromeIcon(this.doc, ['M6 3h4l-.5 4 2 2v1H4.5V9l2-2L6 3Z', 'M8 10v4']),
    );
    pinBtn.setAttribute('aria-label', '固定悬浮窗');
    pinBtn.addEventListener('click', (e) => {
      if (this.requireTrusted && !e.isTrusted) return;
      e.stopPropagation();
      this.setPinned(!this.pinned);
    });

    const dockBtn = this.doc.createElement('button');
    dockBtn.type = 'button';
    dockBtn.className = 'wa-ctl';
    dockBtn.appendChild(createChromeIcon(this.doc, ['M2.5 3.5h11v9h-11z', 'M9.5 3.5v9']));
    dockBtn.title = '切换到右侧边栏';
    dockBtn.setAttribute('aria-label', '切换到右侧边栏');
    dockBtn.addEventListener('click', (e) => {
      if (this.requireTrusted && !e.isTrusted) return;
      e.stopPropagation();
      this.close();
      this.opts.onDockSidePanel();
    });

    const closeBtn = this.doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'wa-ctl';
    closeBtn.appendChild(createChromeIcon(this.doc, ['M4 4l8 8', 'M12 4l-8 8']));
    closeBtn.title = '关闭 (Esc)';
    closeBtn.setAttribute('aria-label', '关闭悬浮窗');
    closeBtn.addEventListener('click', (e) => {
      if (this.requireTrusted && !e.isTrusted) return;
      e.stopPropagation();
      this.close();
    });

    actions.append(pinBtn, dockBtn, closeBtn);
    bar.append(title, actions);

    const iframe = this.doc.createElement('iframe');
    iframe.className = 'wa-frame';
    iframe.src = this.opts.iframeUrl;
    iframe.allow = 'clipboard-write';
    iframe.title = 'WithAnki Floating Study Panel';

    winEl.append(bar, iframe);
    shadow.append(style, winEl);
    (this.doc.body ?? this.doc.documentElement).appendChild(host);

    this.host = host;
    this.shadow = shadow;
    this.winEl = winEl;
    this.iframeEl = iframe;
    this.pinBtn = pinBtn;
    this.setPinned(this.pinned);
    const initialPos =
      this.pinned && this.currentPos
        ? clampFloatingPosition(this.currentPos, layout, viewport)
        : { left: layout.left, top: layout.top };
    this.applyRect({ ...layout, ...initialPos });
    this.attachDrag(bar);
  }

  close(): void {
    const wasOpen = Boolean(this.host?.isConnected);
    if (this.host?.isConnected) {
      this.host.remove();
    }
    this.host = null;
    this.shadow = null;
    this.winEl = null;
    this.iframeEl = null;
    this.pinBtn = null;
    this.pinned = false;
    if (wasOpen) this.opts.onClose?.();
  }

  destroy(): void {
    this.close();
    this.win.removeEventListener('message', this.handleWindowMessage);
    this.win.removeEventListener('resize', this.handleWindowResize);
    this.doc.removeEventListener('mousedown', this.handleOutsideMouseDown, true);
    this.doc.removeEventListener('keydown', this.handleKeyDown, true);
  }

  private applyRect(layout: FloatingLayout): void {
    if (!this.winEl) return;
    this.winEl.style.left = `${layout.left}px`;
    this.winEl.style.top = `${layout.top}px`;
    this.winEl.style.width = `${layout.width}px`;
    this.winEl.style.height = `${layout.height}px`;
    this.currentPos = { left: layout.left, top: layout.top };
  }

  private attachDrag(bar: HTMLDivElement): void {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    bar.addEventListener('pointerdown', (e) => {
      if (this.requireTrusted && !e.isTrusted) return;
      if (e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest('button')) return;
      if (!this.winEl) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = Number.parseFloat(this.winEl.style.left) || 0;
      origTop = Number.parseFloat(this.winEl.style.top) || 0;
      bar.classList.add('dragging');
      bar.setPointerCapture?.(e.pointerId);
      if (this.iframeEl) this.iframeEl.style.pointerEvents = 'none';
    });

    bar.addEventListener('pointermove', (e) => {
      if (!dragging || !this.winEl) return;
      const clamped = clampFloatingPosition(
        { left: origLeft + (e.clientX - startX), top: origTop + (e.clientY - startY) },
        {
          width: this.winEl.offsetWidth || Number.parseFloat(this.winEl.style.width) || FLOAT_WIDTH,
          height: this.winEl.offsetHeight || Number.parseFloat(this.winEl.style.height) || 420,
        },
        { width: this.win.innerWidth, height: this.win.innerHeight },
      );
      this.winEl.style.left = `${clamped.left}px`;
      this.winEl.style.top = `${clamped.top}px`;
      this.currentPos = clamped;
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      bar.classList.remove('dragging');
      if (this.iframeEl) this.iframeEl.style.pointerEvents = 'auto';
    };
    bar.addEventListener('pointerup', endDrag);
    bar.addEventListener('pointercancel', endDrag);
    bar.addEventListener('lostpointercapture', endDrag);
  }

  private readonly handleWindowResize = (): void => {
    if (!this.host?.isConnected || !this.winEl || !this.currentPos) return;
    const viewport = { width: this.win.innerWidth, height: this.win.innerHeight };
    const sized = computeFloatingRect(null, viewport);
    const clamped = clampFloatingPosition(
      this.currentPos,
      { width: sized.width, height: sized.height },
      viewport,
    );
    this.applyRect({ width: sized.width, height: sized.height, ...clamped });
  };

  private readonly handleOutsideMouseDown = (e: MouseEvent): void => {
    if (this.requireTrusted && !e.isTrusted) return;
    if (!this.host?.isConnected || this.pinned) return;
    const path = e.composedPath?.() ?? [];
    if (path.includes(this.host)) return;
    if (
      path.some((n) => n instanceof HTMLElement && n.getAttribute('data-withanki-host') === '1')
    ) {
      return;
    }
    this.close();
  };

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (this.requireTrusted && !e.isTrusted) return;
    if (e.key === 'Escape' && this.host?.isConnected && !this.pinned) {
      this.close();
    }
  };

  private readonly handleWindowMessage = (e: MessageEvent): void => {
    // Fail-closed: require exact iframe Window source AND verified extension origin.
    if (!this.iframeEl?.contentWindow || e.source !== this.iframeEl.contentWindow) return;
    if (this.allowedOrigins.size === 0 || !this.allowedOrigins.has(e.origin)) return;
    const data = e.data as { source?: string; type?: string } | null;
    if (data?.source !== 'withanki-float') return;
    if (data.type === 'CLOSE' && !this.pinned) {
      this.close();
    }
  };
}
