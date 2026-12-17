import { sha256Hex } from './hash';

export type StudyMode = 'en_study' | 'zh_to_en';
export type LlmProtocol = 'openai-compatible' | 'anthropic' | 'gemini';
export type StructuredOutputMode =
  'json_schema' | 'json_object' | 'anthropic_json' | 'gemini_schema';

export type LlmProviderPresetId =
  | 'openai'
  | 'deepseek'
  | 'anthropic'
  | 'gemini'
  | 'openrouter'
  | 'siliconflow'
  | 'qwen'
  | 'zhipu'
  | 'moonshot'
  | 'ollama'
  | 'custom';

export interface LlmProviderPreset {
  readonly id: LlmProviderPresetId;
  readonly label: string;
  readonly protocol: LlmProtocol;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly structuredMode: StructuredOutputMode;
  readonly requiresApiKey: boolean;
  readonly disableThinkingStyle: 'none' | 'deepseek_off' | 'gemini_zero' | 'anthropic_off';
}

export const LLM_PROVIDER_PRESETS: readonly LlmProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    structuredMode: 'json_schema',
    requiresApiKey: true,
    disableThinkingStyle: 'none',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    structuredMode: 'json_object',
    requiresApiKey: true,
    disableThinkingStyle: 'deepseek_off',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-haiku-5-5',
    structuredMode: 'anthropic_json',
    requiresApiKey: true,
    disableThinkingStyle: 'anthropic_off',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-3.5-flash-lite',
    structuredMode: 'gemini_schema',
    requiresApiKey: true,
    disableThinkingStyle: 'gemini_zero',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    structuredMode: 'json_object',
    requiresApiKey: true,
    disableThinkingStyle: 'none',
  },
  {
    id: 'siliconflow',
    label: 'SiliconFlow (硅基流动)',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    structuredMode: 'json_object',
    requiresApiKey: true,
    disableThinkingStyle: 'none',
  },
  {
    id: 'qwen',
    label: 'Qwen DashScope (通义千问)',
    protocol: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    structuredMode: 'json_object',
    requiresApiKey: true,
    disableThinkingStyle: 'none',
  },
  {
    id: 'zhipu',
    label: 'Zhipu GLM (智谱)',
    protocol: 'openai-compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    structuredMode: 'json_object',
    requiresApiKey: true,
    disableThinkingStyle: 'none',
  },
  {
    id: 'moonshot',
    label: 'Moonshot Kimi',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    structuredMode: 'json_object',
    requiresApiKey: true,
    disableThinkingStyle: 'none',
  },
  {
    id: 'ollama',
    label: 'Ollama (本地)',
    protocol: 'openai-compatible',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:7b',
    structuredMode: 'json_object',
    requiresApiKey: false,
    disableThinkingStyle: 'none',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    structuredMode: 'json_object',
    requiresApiKey: true,
    disableThinkingStyle: 'none',
  },
] as const;

export function getPresetById(id: LlmProviderPresetId): LlmProviderPreset {
  return LLM_PROVIDER_PRESETS.find((p) => p.id === id) ?? LLM_PROVIDER_PRESETS[0]!;
}

export const LIMITS = {
  MAX_SELECTION_CHARS: 600,
  MAX_FOLLOWUP_TURNS: 3,
  MAX_FOLLOWUP_TOKENS: 300,
  MAX_REPAIR_ATTEMPTS: 1,
  MAX_QUEUE_ITEMS: 500,
  MAX_DIAGNOSTIC_EVENTS: 50,
  DICT_TIMEOUT_MS: 1500,
  BUNDLE_MAX_BYTES: 250 * 1024,
  SYSTEM_PROMPT_MAX_TOKENS_EST: 200,
} as const;

export const STORAGE_KEYS = {
  SETTINGS: 'withanki.settings.v1',
  SESSION_KEYS: 'withanki.sessionKeys.v1',
  PENDING_SELECTION: 'withanki.pendingSelection.v1',
  ACTIVE_SELECTIONS: 'withanki.activeSelections.v1',
  SESSION_SNAPSHOT: 'withanki.sessionSnapshot.v1',
  OFFLINE_QUEUE: 'withanki.offlineQueue.v1',
  DIAGNOSTICS: 'withanki.diagnostics.v1',
  MULTI_CARD_TIP_SHOWN: 'withanki.multiCardTipShown.v1',
} as const;

export const NOTE_TYPES = {
  TSC: 'WithAnki_TSC_v1',
  GRAMMAR_CLOZE: 'WithAnki_GrammarCloze_v1',
  ZH_TO_EN: 'WithAnki_ZhToEn_v1',
} as const;

export type NoteTypeName = (typeof NOTE_TYPES)[keyof typeof NOTE_TYPES];

export const NOTE_TYPE_FIELDS = {
  [NOTE_TYPES.TSC]: [
    'TargetKey',
    'TargetDisplay',
    'SentenceMarked',
    'SentencePlain',
    'MeaningContext',
    'IPA_POS',
    'AudioSentence',
    'GrammarNotes',
    'SentenceTrans',
    'SourceMeta',
  ],
  [NOTE_TYPES.GRAMMAR_CLOZE]: [
    'ClozeKey',
    'ClozeText',
    'SentencePlain',
    'RuleSummary',
    'GrammarDetails',
    'AudioSentence',
    'SourceMeta',
  ],
  [NOTE_TYPES.ZH_TO_EN]: [
    'SourceKey',
    'ChinesePrompt',
    'RegisterHint',
    'EnglishMarked',
    'SentencePlain',
    'AudioSentence',
    'NuanceNotes',
    'SourceMeta',
  ],
} as const;

export type ErrorCode =
  | 'SELECTION_EMPTY'
  | 'SELECTION_TOO_LONG'
  | 'SIDE_PANEL_GESTURE_REQUIRED'
  | 'HOST_PERMISSION_DENIED'
  | 'LLM_NOT_CONFIGURED'
  | 'LLM_AUTH_FAILED'
  | 'LLM_ORIGIN_FORBIDDEN'
  | 'LLM_RATE_LIMITED'
  | 'LLM_NETWORK_ERROR'
  | 'LLM_SCHEMA_INVALID'
  | 'SPAN_MATCH_FAILED'
  | 'ANKI_UNREACHABLE'
  | 'ANKI_PERMISSION_DENIED'
  | 'ANKI_MODEL_SCHEMA_MISMATCH'
  | 'ANKI_EDITOR_LOCKED'
  | 'ANKI_DUPLICATE'
  | 'ANKI_UNKNOWN_ERROR'
  | 'TTS_FAILED_FALLBACK'
  | 'QUEUE_STORAGE_ERROR';

export interface AppError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  detail?: string;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppError };

export interface WithAnkiSettings {
  presetId: LlmProviderPresetId;
  protocol: LlmProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  structuredMode: StructuredOutputMode;
  sessionOnlyKeys: boolean;
  ankiUrl: string;
  ankiApiKey: string;
  deckName: string;
  azureTtsRegion: string;
  azureTtsKey: string;
  azureTtsVoice: string;
  enableDictIpa: boolean;
}

export const DEFAULT_SETTINGS: WithAnkiSettings = {
  presetId: 'openai',
  protocol: 'openai-compatible',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  apiKey: '',
  structuredMode: 'json_schema',
  sessionOnlyKeys: false,
  ankiUrl: 'http://127.0.0.1:8765',
  ankiApiKey: '',
  deckName: 'WithAnki::English',
  azureTtsRegion: '',
  azureTtsKey: '',
  azureTtsVoice: 'en-US-AvaMultilingualNeural',
  enableDictIpa: true,
};

export interface SpanRef {
  t: string;
  n: number;
}

export interface EnStudyVocabItem {
  k: string;
  pos: string;
  m: string;
  sp: SpanRef[];
  ex?: string;
}

export interface EnStudyClozeItem {
  sp: SpanRef[];
  h: string;
  r: string;
}

export interface EnStudyLlmPayload {
  tr: string;
  gr: string;
  items: EnStudyVocabItem[];
  clz?: EnStudyClozeItem | null;
}

export interface ZhToEnHighlightItem {
  t: string;
  n: number;
  m: string;
}

export interface ZhToEnLlmPayload {
  en: string;
  alt?: string;
  reg: 'casual' | 'neutral' | 'formal';
  nu: string;
  hl: ZhToEnHighlightItem[];
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface SourceContext {
  sourceUrl: string;
  sourceTitle: string;
}

export interface CompiledNote {
  id: string;
  modelName: NoteTypeName;
  fields: Record<string, string>;
  tags: string[];
  sentencePlainForTts: string;
  label: string;
}

export interface PendingSelection {
  requestId: number;
  tabId?: number;
  sentence: string;
  selectedText: string;
  mode: StudyMode;
  sourceUrl: string;
  sourceTitle: string;
  truncated: boolean;
  createdAt: number;
}

export interface FollowupTurn {
  role: 'user' | 'assistant';
  content: string;
}

export type StudySessionStatus =
  'idle' | 'analyzing' | 'repairing' | 'ready' | 'importing' | 'completed' | 'error';

export type QueueItemStatus = 'pending' | 'syncing' | 'synced' | 'duplicate_skipped' | 'failed';

export interface QueueItem {
  id: string;
  deckName: string;
  note: CompiledNote;
  status: QueueItemStatus;
  retryCount: number;
  lastErrorCode?: ErrorCode;
  createdAt: number;
  updatedAt: number;
}

export interface ImportItemOutcome {
  noteId: string;
  label: string;
  status: 'imported' | 'duplicate' | 'queued_offline' | 'failed';
  errorCode?: ErrorCode;
  message?: string;
}

export interface ImportBatchSummary {
  outcomes: ImportItemOutcome[];
  ttsUsed: 'azure' | 'fallback_native' | 'skipped';
  ttsWarning?: ErrorCode;
  showMultiCardTip: boolean;
}

export interface DiagnosticEvent {
  ts: number;
  scope: 'llm' | 'anki' | 'tts' | 'dict' | 'compiler' | 'ui' | 'queue';
  action: string;
  ok: boolean;
  durationMs: number;
  errorCode?: ErrorCode;
  usage?: TokenUsage;
  meta?: Record<string, string | number | boolean>;
}

export interface AnkiDupStatus {
  sameSentenceExists: boolean;
  otherSentenceExists: boolean;
}

export type RuntimeMessage =
  | {
      type: 'SELECTION_TRIGGER';
      payload: Omit<PendingSelection, 'requestId' | 'createdAt'>;
    }
  | {
      type: 'CACHE_ACTIVE_SELECTION';
      payload: Omit<PendingSelection, 'requestId' | 'createdAt'>;
    }
  | {
      type: 'CLEAR_ACTIVE_SELECTION';
    }
  | {
      type: 'REFRESH_QUEUE_BADGE';
    }
  | {
      type: 'ANKI_TEST_AND_AUTHORIZE';
      payload: { ankiUrl: string; ankiApiKey: string };
    }
  | {
      type: 'ANKI_CHECK_LEMMAS';
      payload: { sentence: string; lemmas: string[] };
    }
  | {
      type: 'DICT_LOOKUP_IPA';
      payload: { words: string[] };
    }
  | {
      type: 'IMPORT_BATCH';
      payload: { deckName: string; notes: CompiledNote[]; sentencePlainForTts: string };
    }
  | {
      type: 'SYNC_OFFLINE_QUEUE';
    }
  | {
      type: 'REMOVE_QUEUE_ITEM';
      payload: { id: string };
    }
  | {
      type: 'CLEAR_QUEUE';
    };

export function normalizeKeyText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function makeTargetKey(lemma: string, sentencePlain: string): string {
  const normLemma = normalizeKeyText(lemma);
  const hash = sha256Hex(normalizeKeyText(sentencePlain)).slice(0, 6);
  return `${normLemma} | #${hash}`;
}

export function makeClozeKey(sentencePlain: string, spans: readonly SpanRef[]): string {
  const normSpanSig = spans.map((s) => `${normalizeKeyText(s.t)}:${s.n}`).join('+');
  const hash = sha256Hex(`${normalizeKeyText(sentencePlain)}|${normSpanSig}`).slice(0, 8);
  return `cloze | #${hash}`;
}

export function makeZhToEnKey(chinesePrompt: string, englishPlain: string): string {
  const hash = sha256Hex(
    `${normalizeKeyText(chinesePrompt)}|${normalizeKeyText(englishPlain)}`,
  ).slice(0, 8);
  return `zh2en | #${hash}`;
}

export function makeGroupTag(sentencePlain: string): string {
  return `wa::grp::${sha256Hex(normalizeKeyText(sentencePlain)).slice(0, 8)}`;
}

export function makeAudioFilename(sentencePlain: string, voiceName: string): string {
  const hash = sha256Hex(
    `${normalizeKeyText(sentencePlain)}|${voiceName.trim().toLowerCase()}`,
  ).slice(0, 12);
  return `wa_tts_${hash}.mp3`;
}
