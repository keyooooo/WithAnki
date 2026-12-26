import { type DiagnosticEvent, LIMITS, STORAGE_KEYS } from '../shared/contracts';

export interface SessionStorageLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /sk-[A-Za-z0-9_-]{12,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=:-]{8,}/gi,
  /(Ocp-Apim-Subscription-Key|x-api-key|x-goog-api-key|Authorization|apiKey|azureTtsKey|ankiApiKey)["']?\s*[:=]\s*["']?(?:(?:Bearer|Basic|Token)\s+)?[^\s,"'}]+/gi,
];

export function redactSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let out = input;
  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      out = out.split(trimmed).join('[REDACTED]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

export function sanitizeDiagnosticEvent(
  event: DiagnosticEvent,
  extraSecrets: readonly string[] = [],
): DiagnosticEvent {
  const cleanMeta: Record<string, string | number | boolean> | undefined = event.meta
    ? Object.fromEntries(
        Object.entries(event.meta).map(([k, v]) => {
          if (/key|token|secret|auth/i.test(k) && typeof v === 'string') {
            return [k, '[REDACTED]'];
          }
          return [k, typeof v === 'string' ? redactSecrets(v, extraSecrets) : v];
        }),
      )
    : undefined;

  return {
    ...event,
    action: redactSecrets(event.action, extraSecrets),
    meta: cleanMeta,
  };
}

function getDefaultStorage(): SessionStorageLike | null {
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    return {
      get: (key) => chrome.storage.session.get(key),
      set: (items) => chrome.storage.session.set(items),
    };
  }
  return null;
}

export class DiagnosticsStore {
  private readonly storage: SessionStorageLike | null;
  private memoryFallback: DiagnosticEvent[] = [];
  private writeChain: Promise<void> = Promise.resolve();

  constructor(storage?: SessionStorageLike | null) {
    this.storage = storage === undefined ? getDefaultStorage() : storage;
  }

  record(event: DiagnosticEvent, extraSecrets: readonly string[] = []): Promise<void> {
    const task = this.writeChain.then(async () => {
      try {
        const clean = sanitizeDiagnosticEvent(event, extraSecrets);
        const list = await this.list();
        const next = [...list, clean].slice(-LIMITS.MAX_DIAGNOSTIC_EVENTS);
        if (this.storage) {
          await this.storage.set({ [STORAGE_KEYS.DIAGNOSTICS]: next });
        } else {
          this.memoryFallback = next;
        }
      } catch {
        // Diagnostics must never surface unhandled storage rejections into user workflows.
      }
    });
    this.writeChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async list(): Promise<DiagnosticEvent[]> {
    if (this.storage) {
      const raw = await this.storage.get(STORAGE_KEYS.DIAGNOSTICS);
      const arr = raw[STORAGE_KEYS.DIAGNOSTICS];
      return Array.isArray(arr) ? (arr as DiagnosticEvent[]) : [];
    }
    return [...this.memoryFallback];
  }

  clear(): Promise<void> {
    const task = this.writeChain.then(async () => {
      try {
        if (this.storage) {
          await this.storage.set({ [STORAGE_KEYS.DIAGNOSTICS]: [] });
        } else {
          this.memoryFallback = [];
        }
      } catch {
        // Ignore storage errors on best-effort log clear.
      }
    });
    this.writeChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async exportRedactedJson(extraSecrets: readonly string[] = []): Promise<string> {
    const events = await this.list();
    const payload = {
      exportedAt: new Date().toISOString(),
      count: events.length,
      events: events.map((e) => sanitizeDiagnosticEvent(e, extraSecrets)),
    };
    return redactSecrets(JSON.stringify(payload, null, 2), extraSecrets);
  }
}
