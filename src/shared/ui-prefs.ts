export type DisplayMode = 'floating' | 'sidepanel';
export type TriggerPlacement = 'above' | 'below' | 'hidden';

export const MAX_SELECTION_CHARS = 600;
export const UI_PREFS_STORAGE_KEY = 'withanki.uiPrefs.v1' as const;

export interface UiPrefs {
  displayMode: DisplayMode;
  triggerPlacement: TriggerPlacement;
  triggerRequireAlt: boolean;
}

export const DEFAULT_UI_PREFS: UiPrefs = {
  displayMode: 'floating',
  triggerPlacement: 'above',
  triggerRequireAlt: false,
};

export function sanitizeUiPrefs(raw: unknown): UiPrefs {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    displayMode:
      obj.displayMode === 'floating' || obj.displayMode === 'sidepanel'
        ? obj.displayMode
        : DEFAULT_UI_PREFS.displayMode,
    triggerPlacement:
      obj.triggerPlacement === 'above' ||
      obj.triggerPlacement === 'below' ||
      obj.triggerPlacement === 'hidden'
        ? obj.triggerPlacement
        : DEFAULT_UI_PREFS.triggerPlacement,
    triggerRequireAlt:
      typeof obj.triggerRequireAlt === 'boolean'
        ? obj.triggerRequireAlt
        : DEFAULT_UI_PREFS.triggerRequireAlt,
  };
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
  try {
    const raw = await getter(UI_PREFS_STORAGE_KEY);
    return sanitizeUiPrefs(raw[UI_PREFS_STORAGE_KEY]);
  } catch {
    return { ...DEFAULT_UI_PREFS };
  }
}
