import {
  type AppError,
  LIMITS,
  type Result,
  type TokenUsage,
  type WithAnkiSettings,
} from '../shared/contracts';
import { type FetchLike, fetchWithTimeout } from './http-timeout';
import { isRecord } from './llm-validation';

export type { FetchLike };

export interface RawLlmResponse {
  text: string;
  usage: TokenUsage;
  finishReason?: string;
  hasReasoningOnly?: boolean;
}

export function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url.trim());
}

function supportsGeminiThinkingZero(model: string): boolean {
  const lower = model.trim().toLowerCase();
  // Only Gemini 2.5 Flash models accept thinkingBudget: 0; 1.5/2.0 reject thinkingConfig and Gemini 3+ moved to thinkingLevel.
  return /^gemini-2\.5-flash/i.test(lower);
}

function isOpenAiReasoningModel(model: string): boolean {
  const normalized = model
    .trim()
    .toLowerCase()
    .replace(/^openai\//, '');
  return /^(?:o1|o3|o4)(?:$|[-_])|^gpt-5(?:$|[-_.])/i.test(normalized);
}

function classifyHttpError(status: number, baseUrl: string, bodyText: string): AppError {
  if (status === 403 && isLocalUrl(baseUrl)) {
    return {
      code: 'LLM_ORIGIN_FORBIDDEN',
      message:
        '本地 Ollama 拒绝了浏览器扩展 Origin（403），请设置环境变量 OLLAMA_ORIGINS="chrome-extension://<你的扩展ID>" 后重启 Ollama。',
      retryable: false,
      detail: bodyText.slice(0, 200),
    };
  }
  if (status === 401 || status === 403) {
    return {
      code: 'LLM_AUTH_FAILED',
      message: `大模型鉴权失败（HTTP ${status}），请检查 API Key 与权限。`,
      retryable: false,
      detail: bodyText.slice(0, 200),
    };
  }
  if (status === 429) {
    return {
      code: 'LLM_RATE_LIMITED',
      message: '请求频率超限（HTTP 429），请稍后重试。',
      retryable: true,
      detail: bodyText.slice(0, 200),
    };
  }
  return {
    code: 'LLM_NETWORK_ERROR',
    message: `大模型接口返回 HTTP ${status}`,
    retryable: status >= 500,
    detail: bodyText.slice(0, 200),
  };
}

export async function callProviderRaw(opts: {
  settings: WithAnkiSettings;
  systemPrompt: string;
  messages: readonly { role: 'user' | 'assistant'; content: string }[];
  schema?: object;
  schemaName?: string;
  omitResponseFormat?: boolean;
  maxTokens: number;
  signal?: AbortSignal;
  fetchImpl: FetchLike;
}): Promise<Result<RawLlmResponse>> {
  const {
    settings,
    systemPrompt,
    messages,
    schema,
    schemaName,
    omitResponseFormat,
    maxTokens,
    signal,
    fetchImpl,
  } = opts;
  const baseUrl = settings.baseUrl.replace(/\/+$/, '');
  const apiKey = settings.apiKey.trim();

  if (!baseUrl || !settings.model.trim()) {
    return {
      ok: false,
      error: {
        code: 'LLM_NOT_CONFIGURED',
        message: '请先在设置中配置模型 Base URL 与模型名称。',
        retryable: false,
      },
    };
  }
  if (settings.presetId !== 'ollama' && !isLocalUrl(baseUrl) && !apiKey) {
    return {
      ok: false,
      error: {
        code: 'LLM_NOT_CONFIGURED',
        message: '请先在设置中填写 API Key。',
        retryable: false,
      },
    };
  }

  let url: string;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let body: Record<string, unknown>;

  if (settings.protocol === 'anthropic') {
    url = `${baseUrl}/messages`;
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
    body = {
      model: settings.model.trim(),
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    };
  } else if (settings.protocol === 'gemini') {
    const modelId = settings.model.trim();
    url = `${baseUrl}/models/${encodeURIComponent(modelId)}:generateContent`;
    headers['x-goog-api-key'] = apiKey;
    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: maxTokens,
      temperature: 0.2,
    };
    if (supportsGeminiThinkingZero(modelId)) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    if (schema) {
      generationConfig.responseMimeType = 'application/json';
      generationConfig.responseJsonSchema = schema;
    }
    body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      generationConfig,
    };
  } else {
    const modelId = settings.model.trim();
    const reasoningModel = isOpenAiReasoningModel(modelId);
    url = `${baseUrl}/chat/completions`;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (settings.presetId === 'openrouter') headers['X-Title'] = 'WithAnki';
    body = {
      model: modelId,
      ...(reasoningModel
        ? { max_completion_tokens: maxTokens }
        : { temperature: 0.2, max_tokens: maxTokens }),
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages.map((m) => ({ role: m.role, content: m.content })),
      ],
    };
    if (schema && !omitResponseFormat) {
      body.response_format =
        settings.structuredMode === 'json_schema'
          ? {
              type: 'json_schema',
              json_schema: { name: schemaName ?? 'withanki_output', strict: true, schema },
            }
          : { type: 'json_object' };
    }
  }

  const fetched = await fetchWithTimeout(
    fetchImpl,
    url,
    { method: 'POST', headers, body: JSON.stringify(body), signal },
    LIMITS.LLM_TIMEOUT_MS,
  );
  if (!fetched.ok) {
    return {
      ok: false,
      error: {
        code: 'LLM_NETWORK_ERROR',
        message: fetched.timedOut
          ? '大模型响应超时，请稍后重试或切换更快的模型。'
          : '连接大模型接口失败，请检查网络或域名权限。',
        retryable: !fetched.abortedByCaller,
        detail: fetched.error instanceof Error ? fetched.error.message : String(fetched.error),
      },
    };
  }

  const { response: res, cleanup, isTimedOut, isAbortedByCaller } = fetched;
  try {
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, error: classifyHttpError(res.status, baseUrl, errText) };
    }

    let json: Record<string, unknown>;
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch (err) {
      if (isTimedOut() || isAbortedByCaller()) {
        return {
          ok: false,
          error: {
            code: 'LLM_NETWORK_ERROR',
            message: isTimedOut()
              ? '读取大模型响应超时（超过 45 秒），请稍后重试或换用更快的模型。'
              : '请求已取消。',
            retryable: !isAbortedByCaller(),
            detail: err instanceof Error ? err.message : String(err),
          },
        };
      }
      return {
        ok: false,
        error: {
          code: 'LLM_SCHEMA_INVALID',
          message: '大模型返回了非 JSON 响应体。',
          retryable: true,
        },
      };
    }

    return { ok: true, data: parseProviderResponse(settings.protocol, json) };
  } finally {
    cleanup();
  }
}

function parseProviderResponse(
  protocol: WithAnkiSettings['protocol'],
  json: Record<string, unknown>,
): RawLlmResponse {
  if (protocol === 'anthropic') {
    const content = Array.isArray(json.content) ? json.content : [];
    const textBlock = content.find((b) => isRecord(b) && b.type === 'text') as
      | { text?: string }
      | undefined;
    const u = isRecord(json.usage) ? json.usage : {};
    const promptTokens = typeof u.input_tokens === 'number' ? u.input_tokens : 0;
    const completionTokens = typeof u.output_tokens === 'number' ? u.output_tokens : 0;
    return {
      text: textBlock?.text ?? '',
      usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
      finishReason: typeof json.stop_reason === 'string' ? json.stop_reason : undefined,
    };
  }

  if (protocol === 'gemini') {
    const candidates = Array.isArray(json.candidates) ? json.candidates : [];
    const first = candidates[0];
    const parts =
      isRecord(first) && isRecord(first.content) && Array.isArray(first.content.parts)
        ? first.content.parts
        : [];
    const answerParts: string[] = [];
    let sawThoughtPart = false;
    for (const part of parts) {
      if (!isRecord(part) || typeof part.text !== 'string') continue;
      if (part.thought === true) {
        sawThoughtPart = true;
        continue;
      }
      answerParts.push(part.text);
    }
    const text = answerParts.join('');
    const u = isRecord(json.usageMetadata) ? json.usageMetadata : {};
    const promptTokens = typeof u.promptTokenCount === 'number' ? u.promptTokenCount : 0;
    const completionTokens =
      typeof u.candidatesTokenCount === 'number' ? u.candidatesTokenCount : 0;
    return {
      text,
      usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
      finishReason:
        isRecord(first) && typeof first.finishReason === 'string' ? first.finishReason : undefined,
      hasReasoningOnly: !text.trim() && sawThoughtPart,
    };
  }

  const choices = Array.isArray(json.choices) ? json.choices : [];
  const firstChoice = choices[0];
  let msgContent = '';
  let hasReasoningOnly = false;
  if (isRecord(firstChoice) && isRecord(firstChoice.message)) {
    const rawContent = firstChoice.message.content;
    if (typeof rawContent === 'string') {
      msgContent = rawContent;
    } else if (Array.isArray(rawContent)) {
      msgContent = rawContent
        .map((p) => (isRecord(p) && typeof p.text === 'string' ? p.text : ''))
        .join('');
    }
    const rc = firstChoice.message.reasoning_content;
    if (!msgContent.trim() && typeof rc === 'string' && rc.trim().length > 0) {
      hasReasoningOnly = true;
    }
  }
  const u = isRecord(json.usage) ? json.usage : {};
  const promptTokens = typeof u.prompt_tokens === 'number' ? u.prompt_tokens : 0;
  const completionTokens = typeof u.completion_tokens === 'number' ? u.completion_tokens : 0;
  return {
    text: msgContent,
    usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
    finishReason:
      isRecord(firstChoice) && typeof firstChoice.finish_reason === 'string'
        ? firstChoice.finish_reason
        : undefined,
    hasReasoningOnly,
  };
}
