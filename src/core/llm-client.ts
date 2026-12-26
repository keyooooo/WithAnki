import {
  type AppError,
  type EnStudyLlmPayload,
  type FollowupTurn,
  LIMITS,
  type Result,
  type StudyMode,
  type TokenUsage,
  type WithAnkiSettings,
  type ZhToEnLlmPayload,
} from '../shared/contracts';
import {
  EN_SPEAK_JSON_EXAMPLE,
  EN_SPEAK_JSON_SCHEMA,
  EN_SPEAK_SYSTEM_PROMPT,
  EN_STUDY_JSON_EXAMPLE,
  EN_STUDY_JSON_SCHEMA,
  EN_STUDY_SYSTEM_PROMPT,
  ZH_SPEAK_JSON_EXAMPLE,
  ZH_SPEAK_JSON_SCHEMA,
  ZH_SPEAK_SYSTEM_PROMPT,
  ZH_TO_EN_JSON_EXAMPLE,
  ZH_TO_EN_JSON_SCHEMA,
  ZH_TO_EN_SYSTEM_PROMPT,
} from '../shared/prompts';
import { compileEnStudyNotes, compileZhToEnNotes } from './compiler';
import { callProviderRaw, type FetchLike } from './llm-providers';
import { stripJsonFences, validateEnStudyPayload, validateZhToEnPayload } from './llm-validation';
import { compileSpeakChunkEnNotes, compileSpeakChunkZhNotes } from './speak-compiler';

export type { FetchLike } from './llm-providers';
export { stripJsonFences, validateEnStudyPayload, validateZhToEnPayload } from './llm-validation';

const ZERO_USAGE: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

export interface AnalyzeOutput<T> {
  payload: T;
  usage: TokenUsage;
  repaired: boolean;
  warnings: AppError[];
}

const ANALYSIS_MAX_TOKENS = 3072;

function isLengthFinishReason(reason: string | undefined): boolean {
  if (!reason) return false;
  const norm = reason.toLowerCase();
  return norm === 'length' || norm === 'max_tokens';
}

export async function analyzeSentence(opts: {
  mode: 'en_study';
  text: string;
  selectedText?: string;
  settings: WithAnkiSettings;
  signal?: AbortSignal;
  onRepairStart?: () => void;
  fetchImpl?: FetchLike;
}): Promise<Result<AnalyzeOutput<EnStudyLlmPayload>>>;
export async function analyzeSentence(opts: {
  mode: 'zh_to_en';
  text: string;
  selectedText?: string;
  settings: WithAnkiSettings;
  signal?: AbortSignal;
  onRepairStart?: () => void;
  fetchImpl?: FetchLike;
}): Promise<Result<AnalyzeOutput<ZhToEnLlmPayload>>>;
export async function analyzeSentence(opts: {
  mode: StudyMode;
  text: string;
  selectedText?: string;
  settings: WithAnkiSettings;
  signal?: AbortSignal;
  onRepairStart?: () => void;
  fetchImpl?: FetchLike;
}): Promise<Result<AnalyzeOutput<EnStudyLlmPayload | ZhToEnLlmPayload>>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const isEn = opts.mode === 'en_study';
  const isSpeakMode = opts.settings.cardMode !== 'classic';
  const systemPrompt = isEn
    ? isSpeakMode
      ? EN_SPEAK_SYSTEM_PROMPT
      : EN_STUDY_SYSTEM_PROMPT
    : isSpeakMode
      ? ZH_SPEAK_SYSTEM_PROMPT
      : ZH_TO_EN_SYSTEM_PROMPT;
  const schema = isEn
    ? isSpeakMode
      ? EN_SPEAK_JSON_SCHEMA
      : EN_STUDY_JSON_SCHEMA
    : isSpeakMode
      ? ZH_SPEAK_JSON_SCHEMA
      : ZH_TO_EN_JSON_SCHEMA;
  const jsonExample = isEn
    ? isSpeakMode
      ? EN_SPEAK_JSON_EXAMPLE
      : EN_STUDY_JSON_EXAMPLE
    : isSpeakMode
      ? ZH_SPEAK_JSON_EXAMPLE
      : ZH_TO_EN_JSON_EXAMPLE;
  const schemaName = isEn
    ? isSpeakMode
      ? 'en_speak_v2'
      : 'en_study_v1'
    : isSpeakMode
      ? 'zh_speak_v2'
      : 'zh_to_en_v1';
  const schemaHint =
    opts.settings.protocol === 'anthropic' ||
    (opts.settings.protocol === 'openai-compatible' &&
      opts.settings.structuredMode !== 'json_schema')
      ? `\nJSON example (compact single-line JSON only): ${jsonExample}`
      : '';
  const trimmedFocus = opts.selectedText?.trim() ?? '';
  const focusHint =
    trimmedFocus && trimmedFocus !== opts.text.trim() ? `\nFocus: ${trimmedFocus}` : '';
  const userContent = `Input: ${opts.text}${focusHint}${schemaHint}`;

  const firstRes = await callProviderRaw({
    settings: opts.settings,
    systemPrompt,
    messages: [{ role: 'user', content: userContent }],
    schema,
    schemaName,
    maxTokens: ANALYSIS_MAX_TOKENS,
    signal: opts.signal,
    fetchImpl,
  });
  if (!firstRes.ok) return firstRes;

  let totalUsage = addUsage(ZERO_USAGE, firstRes.data.usage);

  const tryValidateAndCheckSpans = (
    rawText: string,
    finishReason?: string,
    hasReasoningOnly?: boolean,
  ) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripJsonFences(rawText));
    } catch {
      const trimmed = rawText.trim();
      const truncated = isLengthFinishReason(finishReason);
      const message = hasReasoningOnly
        ? '推理模型的思考过程耗尽了输出长度，未返回最终 JSON（可重试或改用 deepseek-chat）。'
        : truncated
          ? '模型输出达到长度上限，JSON 被截断。'
          : !trimmed
            ? '模型返回了空白内容（部分模型在 json_object 模式下偶发空回包）。'
            : '模型返回内容无法解析为合法 JSON。';
      const detail = hasReasoningOnly
        ? `reasoning_only; finish_reason=${finishReason ?? 'unknown'}`
        : truncated
          ? `finish_reason=${finishReason}; len=${trimmed.length}`
          : !trimmed
            ? `empty content; finish_reason=${finishReason ?? 'unknown'}`
            : `finish_reason=${finishReason ?? 'unknown'}; raw=${trimmed.slice(0, 140)}`;
      return {
        ok: false as const,
        parseFailed: true as const,
        error: {
          code: 'LLM_SCHEMA_INVALID' as const,
          message,
          retryable: true,
          detail,
        },
      };
    }
    if (isEn) {
      const validated = validateEnStudyPayload(parsed);
      if (!validated.ok) return { ...validated, parseFailed: false as const };
      const compiled = isSpeakMode
        ? compileSpeakChunkEnNotes(opts.text, validated.data, { sourceTitle: '', sourceUrl: '' })
        : compileEnStudyNotes(opts.text, validated.data, { sourceTitle: '', sourceUrl: '' });
      if (compiled.vocabNotes.length === 0 && compiled.errors.length > 0) {
        return { ok: false as const, parseFailed: false as const, error: compiled.errors[0]! };
      }
      return { ok: true as const, payload: validated.data, warnings: compiled.errors };
    }
    const validated = validateZhToEnPayload(parsed);
    if (!validated.ok) return { ...validated, parseFailed: false as const };
    const compiled = isSpeakMode
      ? compileSpeakChunkZhNotes(opts.text, validated.data, { sourceTitle: '', sourceUrl: '' })
      : compileZhToEnNotes(opts.text, validated.data, { sourceTitle: '', sourceUrl: '' });
    if (!compiled.primaryNote) {
      return {
        ok: false as const,
        parseFailed: false as const,
        error: compiled.errors[0] ?? {
          code: 'LLM_SCHEMA_INVALID' as const,
          message: 'Empty English result.',
          retryable: true,
        },
      };
    }
    return { ok: true as const, payload: validated.data, warnings: compiled.errors };
  };

  const firstCheck = tryValidateAndCheckSpans(
    firstRes.data.text,
    firstRes.data.finishReason,
    firstRes.data.hasReasoningOnly,
  );
  if (firstCheck.ok && firstCheck.warnings.length === 0) {
    return {
      ok: true,
      data: { payload: firstCheck.payload, usage: totalUsage, repaired: false, warnings: [] },
    };
  }

  // Trigger at most 1 short targeted repair on failure/span mismatch.
  if (opts.signal?.aborted) {
    return {
      ok: false,
      error: { code: 'LLM_NETWORK_ERROR', message: '请求已取消。', retryable: false },
    };
  }
  opts.onRepairStart?.();
  const reason = firstCheck.ok
    ? firstCheck.warnings.map((w) => w.message).join('; ')
    : firstCheck.error.message;

  const firstWasEmpty = !firstRes.data.text.trim();
  const firstFailedParse = !firstCheck.ok && firstCheck.parseFailed;
  const repairMessages: { role: 'user' | 'assistant'; content: string }[] = firstFailedParse
    ? [
        {
          role: 'user',
          content: `${userContent}\nImportant: Previous reply failed JSON parsing (${reason}). Return ONLY one compact minified JSON object (no markdown fences, <= 3 items, brief Chinese notes) matching the example.`,
        },
      ]
    : [
        { role: 'user', content: userContent },
        { role: 'assistant', content: firstRes.data.text.slice(0, 1200) },
        {
          role: 'user',
          content: `Fix JSON error (${reason}). Every sp/hl substring t must appear verbatim in the target sentence. Output compact JSON only.`,
        },
      ];

  const repairRes = await callProviderRaw({
    settings: opts.settings,
    systemPrompt,
    messages: repairMessages,
    schema,
    schemaName,
    omitResponseFormat: firstWasEmpty && opts.settings.structuredMode === 'json_object',
    maxTokens: ANALYSIS_MAX_TOKENS,
    signal: opts.signal,
    fetchImpl,
  });

  if (opts.signal?.aborted) {
    return repairRes.ok
      ? {
          ok: false,
          error: {
            code: 'LLM_NETWORK_ERROR',
            message: '请求已取消。',
            retryable: false,
          },
        }
      : repairRes;
  }

  let finalError = firstCheck.ok ? null : firstCheck.error;
  if (repairRes.ok) {
    totalUsage = addUsage(totalUsage, repairRes.data.usage);
    const secondCheck = tryValidateAndCheckSpans(
      repairRes.data.text,
      repairRes.data.finishReason,
      repairRes.data.hasReasoningOnly,
    );
    if (secondCheck.ok) {
      if (!firstCheck.ok || secondCheck.warnings.length <= firstCheck.warnings.length) {
        return {
          ok: true,
          data: {
            payload: secondCheck.payload,
            usage: totalUsage,
            repaired: true,
            warnings: secondCheck.warnings,
          },
        };
      }
      return {
        ok: true,
        data: {
          payload: firstCheck.payload,
          usage: totalUsage,
          repaired: false,
          warnings: firstCheck.warnings,
        },
      };
    }
    finalError = secondCheck.error;
  }

  if (firstCheck.ok) {
    return {
      ok: true,
      data: {
        payload: firstCheck.payload,
        usage: totalUsage,
        repaired: false,
        warnings: firstCheck.warnings,
      },
    };
  }
  return { ok: false, error: finalError ?? firstCheck.error };
}

export async function askFollowup(opts: {
  sentence: string;
  mode: StudyMode;
  summary: string;
  history: readonly FollowupTurn[];
  question: string;
  settings: WithAnkiSettings;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<Result<{ answer: string; usage: TokenUsage }>> {
  const trimmedHistory = opts.history.slice(-LIMITS.MAX_FOLLOWUP_TURNS * 2);
  const sys =
    'You are a concise English tutor. Answer in Simplified Chinese within 120 words, focusing on the given sentence and nuance.';
  const contextMsg = `Mode: ${opts.mode}\nSentence: ${opts.sentence}\nSummary: ${opts.summary}`;
  const messages: { role: 'user' | 'assistant'; content: string }[] = [
    { role: 'user', content: contextMsg },
    { role: 'assistant', content: 'Understood.' },
    ...trimmedHistory,
    { role: 'user', content: opts.question.trim() },
  ];

  const res = await callProviderRaw({
    settings: opts.settings,
    systemPrompt: sys,
    messages,
    maxTokens: LIMITS.MAX_FOLLOWUP_TOKENS,
    signal: opts.signal,
    fetchImpl: opts.fetchImpl ?? fetch,
  });
  if (!res.ok) return res;
  return { ok: true, data: { answer: res.data.text.trim(), usage: res.data.usage } };
}
