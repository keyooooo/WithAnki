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
