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
  EN_STUDY_JSON_SCHEMA,
  EN_STUDY_SYSTEM_PROMPT,
  ZH_TO_EN_JSON_SCHEMA,
  ZH_TO_EN_SYSTEM_PROMPT,
} from '../shared/prompts';
import { compileEnStudyNotes, compileZhToEnNotes } from './compiler';
import { callProviderRaw, type FetchLike } from './llm-providers';
import { stripJsonFences, validateEnStudyPayload, validateZhToEnPayload } from './llm-validation';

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
  const systemPrompt = isEn ? EN_STUDY_SYSTEM_PROMPT : ZH_TO_EN_SYSTEM_PROMPT;
  const schema = isEn ? EN_STUDY_JSON_SCHEMA : ZH_TO_EN_JSON_SCHEMA;
  const schemaHint =
    opts.settings.structuredMode === 'json_object' || opts.settings.protocol === 'anthropic'
      ? `\nSchema:${JSON.stringify(schema)}`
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
    schemaName: isEn ? 'en_study_v1' : 'zh_to_en_v1',
    maxTokens: 700,
    signal: opts.signal,
    fetchImpl,
  });
  if (!firstRes.ok) return firstRes;

  let totalUsage = addUsage(ZERO_USAGE, firstRes.data.usage);

  const tryValidateAndCheckSpans = (rawText: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripJsonFences(rawText));
    } catch {
      return {
        ok: false as const,
        error: {
          code: 'LLM_SCHEMA_INVALID' as const,
          message: 'JSON parse failed.',
          retryable: true,
        },
      };
    }
    if (isEn) {
      const validated = validateEnStudyPayload(parsed);
      if (!validated.ok) return validated;
      const compiled = compileEnStudyNotes(opts.text, validated.data, {
        sourceTitle: '',
        sourceUrl: '',
      });
      if (compiled.vocabNotes.length === 0 && compiled.errors.length > 0) {
        return { ok: false as const, error: compiled.errors[0]! };
      }
      return { ok: true as const, payload: validated.data, warnings: compiled.errors };
    }
    const validated = validateZhToEnPayload(parsed);
    if (!validated.ok) return validated;
    const compiled = compileZhToEnNotes(opts.text, validated.data, {
      sourceTitle: '',
      sourceUrl: '',
    });
    if (!compiled.primaryNote) {
      return {
        ok: false as const,
        error: compiled.errors[0] ?? {
          code: 'LLM_SCHEMA_INVALID' as const,
          message: 'Empty English result.',
          retryable: true,
        },
      };
    }
    return { ok: true as const, payload: validated.data, warnings: compiled.errors };
  };

  const firstCheck = tryValidateAndCheckSpans(firstRes.data.text);
  if (firstCheck.ok && firstCheck.warnings.length === 0) {
    return {
      ok: true,
      data: { payload: firstCheck.payload, usage: totalUsage, repaired: false, warnings: [] },
    };
  }

  // Trigger at most LIMITS.MAX_REPAIR_ATTEMPTS (1) short targeted repair on failure/span mismatch.
  opts.onRepairStart?.();
  const reason = firstCheck.ok
    ? firstCheck.warnings.map((w) => w.message).join('; ')
    : firstCheck.error.message;

  const repairRes = await callProviderRaw({
    settings: opts.settings,
    systemPrompt,
    messages: [
      { role: 'user', content: userContent },
      { role: 'assistant', content: firstRes.data.text.slice(0, 1200) },
      {
        role: 'user',
        content: `Fix JSON error (${reason}). Every sp/hl substring t must appear verbatim in the target sentence. Output JSON only.`,
      },
    ],
    schema,
    schemaName: isEn ? 'en_study_v1' : 'zh_to_en_v1',
    maxTokens: 700,
    signal: opts.signal,
    fetchImpl,
  });

  if (repairRes.ok) {
    totalUsage = addUsage(totalUsage, repairRes.data.usage);
    const secondCheck = tryValidateAndCheckSpans(repairRes.data.text);
    if (secondCheck.ok) {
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
  }

  if (firstCheck.ok) {
    return {
      ok: true,
      data: {
        payload: firstCheck.payload,
        usage: totalUsage,
        repaired: true,
        warnings: firstCheck.warnings,
      },
    };
  }
  return { ok: false, error: firstCheck.error };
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
