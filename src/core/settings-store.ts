import {
  DEFAULT_SETTINGS,
  LLM_PROVIDER_PRESETS,
  STORAGE_KEYS,
  sanitizeUiPrefs,
  type UiPrefs,
  type WithAnkiSettings,
} from '../shared/contracts';
import { loadUiPrefs } from '../shared/ui-prefs';

export { loadUiPrefs };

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
  apiKey?: unknown;
  azureTtsKey?: unknown;
  ankiApiKey?: unknown;
}

function asStr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function sanitizeSettings(raw: unknown): WithAnkiSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const ui = sanitizeUiPrefs(obj);
  return {
    ...DEFAULT_SETTINGS,
    ...ui,
    presetId:
      typeof obj.presetId === 'string' && LLM_PROVIDER_PRESETS.some((p) => p.id === obj.presetId)
        ? (obj.presetId as WithAnkiSettings['presetId'])
        : DEFAULT_SETTINGS.presetId,
    protocol:
      obj.protocol === 'openai-compatible' ||
      obj.protocol === 'anthropic' ||
      obj.protocol === 'gemini'
        ? obj.protocol
        : DEFAULT_SETTINGS.protocol,
    baseUrl: asStr(obj.baseUrl, DEFAULT_SETTINGS.baseUrl),
    model: asStr(obj.model, DEFAULT_SETTINGS.model),
    apiKey: asStr(obj.apiKey, DEFAULT_SETTINGS.apiKey),
    structuredMode:
      obj.structuredMode === 'json_schema' ||
      obj.structuredMode === 'json_object' ||
      obj.structuredMode === 'anthropic_json' ||
      obj.structuredMode === 'gemini_schema'
        ? obj.structuredMode
        : DEFAULT_SETTINGS.structuredMode,
    sessionOnlyKeys: asBool(obj.sessionOnlyKeys, DEFAULT_SETTINGS.sessionOnlyKeys),
    ankiUrl: asStr(obj.ankiUrl, DEFAULT_SETTINGS.ankiUrl),
    ankiApiKey: asStr(obj.ankiApiKey, DEFAULT_SETTINGS.ankiApiKey),
    deckName: asStr(obj.deckName, DEFAULT_SETTINGS.deckName),
    cardMode:
      obj.cardMode === 'speak_chunk' || obj.cardMode === 'classic'
        ? obj.cardMode
        : DEFAULT_SETTINGS.cardMode,
    azureTtsRegion: asStr(obj.azureTtsRegion, DEFAULT_SETTINGS.azureTtsRegion),
    azureTtsKey: asStr(obj.azureTtsKey, DEFAULT_SETTINGS.azureTtsKey),
    azureTtsVoice: asStr(obj.azureTtsVoice, DEFAULT_SETTINGS.azureTtsVoice),
    enableDictIpa: asBool(obj.enableDictIpa, DEFAULT_SETTINGS.enableDictIpa),
  };
}

export async function loadSettings(storage?: DualStorage | null): Promise<WithAnkiSettings> {
  const store = storage === undefined ? getBrowserDualStorage() : storage;
  if (!store) return { ...DEFAULT_SETTINGS };

  const localRaw = await store.localGet(STORAGE_KEYS.SETTINGS);
  const merged = sanitizeSettings(localRaw[STORAGE_KEYS.SETTINGS]);

  if (merged.sessionOnlyKeys) {
    const sessRaw = await store.sessionGet(STORAGE_KEYS.SESSION_KEYS);
    const sessKeys = (sessRaw[STORAGE_KEYS.SESSION_KEYS] ?? {}) as SessionKeysPayload;
    merged.apiKey = asStr(sessKeys.apiKey, '');
    merged.azureTtsKey = asStr(sessKeys.azureTtsKey, '');
    merged.ankiApiKey = asStr(sessKeys.ankiApiKey, '');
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

export function extractOriginPattern(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}
