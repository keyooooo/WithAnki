import {
  DEFAULT_SETTINGS,
  DEFAULT_UI_PREFS,
  STORAGE_KEYS,
  type UiPrefs,
  type WithAnkiSettings,
} from '../shared/contracts';

export interface DualStorage {
  localGet(key: string): Promise<Record<string, unknown>>;
  localSet(items: Record<string, unknown>): Promise<void>;
  sessionGet(key: string): Promise<Record<string, unknown>>;
  sessionSet(items: Record<string, unknown>): Promise<void>;
}

function getBrowserDualStorage(): DualStorage | null {
  if (typeof chrome !== 'undefined' && chrome.storage?.local && chrome.storage?.session) {
    return {
      localGet: (k) => chrome.storage.local.get(k),
      localSet: (i) => chrome.storage.local.set(i),
      sessionGet: (k) => chrome.storage.session.get(k),
      sessionSet: (i) => chrome.storage.session.set(i),
    };
  }
  return null;
}

interface SessionKeysPayload {
  apiKey?: string;
  azureTtsKey?: string;
  ankiApiKey?: string;
}

export async function loadSettings(storage?: DualStorage | null): Promise<WithAnkiSettings> {
  const store = storage === undefined ? getBrowserDualStorage() : storage;
  if (!store) return { ...DEFAULT_SETTINGS };

  const localRaw = await store.localGet(STORAGE_KEYS.SETTINGS);
  const saved = (localRaw[STORAGE_KEYS.SETTINGS] ?? {}) as Partial<WithAnkiSettings>;
  const merged: WithAnkiSettings = { ...DEFAULT_SETTINGS, ...saved };

  if (merged.sessionOnlyKeys) {
    const sessRaw = await store.sessionGet(STORAGE_KEYS.SESSION_KEYS);
    const sessKeys = (sessRaw[STORAGE_KEYS.SESSION_KEYS] ?? {}) as SessionKeysPayload;
    merged.apiKey = sessKeys.apiKey ?? '';
    merged.azureTtsKey = sessKeys.azureTtsKey ?? '';
    merged.ankiApiKey = sessKeys.ankiApiKey ?? '';
  }
  return merged;
}

export async function saveSettings(
  settings: WithAnkiSettings,
  storage?: DualStorage | null,
): Promise<void> {
  const store = storage === undefined ? getBrowserDualStorage() : storage;
  if (!store) return;

  const uiPrefs: UiPrefs = {
    displayMode: settings.displayMode,
    triggerPlacement: settings.triggerPlacement,
    triggerRequireAlt: settings.triggerRequireAlt,
  };

  if (settings.sessionOnlyKeys) {
    const stripped: WithAnkiSettings = {
      ...settings,
      apiKey: '',
      azureTtsKey: '',
      ankiApiKey: '',
    };
    await store.localSet({
      [STORAGE_KEYS.SETTINGS]: stripped,
      [STORAGE_KEYS.UI_PREFS]: uiPrefs,
    });
    await store.sessionSet({
      [STORAGE_KEYS.SESSION_KEYS]: {
        apiKey: settings.apiKey,
        azureTtsKey: settings.azureTtsKey,
        ankiApiKey: settings.ankiApiKey,
      },
    });
  } else {
    await store.localSet({
      [STORAGE_KEYS.SETTINGS]: settings,
      [STORAGE_KEYS.UI_PREFS]: uiPrefs,
    });
    await store.sessionSet({ [STORAGE_KEYS.SESSION_KEYS]: {} });
  }
}

export async function loadUiPrefs(
  localGet?: (key: string) => Promise<Record<string, unknown>>,
): Promise<UiPrefs> {
  const getter =
    localGet ??
    (typeof chrome !== 'undefined' && chrome.storage?.local
      ? (k: string) => chrome.storage.local.get(k)
      : null);
  if (!getter) return { ...DEFAULT_UI_PREFS };
  const raw = await getter(STORAGE_KEYS.UI_PREFS);
  const saved = (raw[STORAGE_KEYS.UI_PREFS] ?? {}) as Partial<UiPrefs>;
  return { ...DEFAULT_UI_PREFS, ...saved };
}

export function extractOriginPattern(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}
