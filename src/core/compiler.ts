import {
  type AppError,
  type CompiledNote,
  type EnStudyLlmPayload,
  makeClozeKey,
  makeGroupTag,
  makeTargetKey,
  makeZhToEnKey,
  NOTE_TYPES,
  type Result,
  type SourceContext,
  type SpanRef,
  type ZhToEnLlmPayload,
} from '../shared/contracts';
import { normalizeTypography } from './sentence';

export interface TextInterval {
  start: number;
  end: number;
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizePlainField(input: string): string {
  return normalizeTypography(input).replace(/[<>]/g, '');
}

export function sanitizeClozePart(input: string): string {
  return input.replace(/::/g, ' : ').replace(/\}\}/g, ') )').replace(/\{\{/g, '( (').trim();
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function hasWordBoundaries(text: string, start: number, end: number): boolean {
  const spanFirst = text[start];
  const spanLast = text[end - 1];
  const leftOk = !isWordChar(spanFirst) || !isWordChar(text[start - 1]);
  const rightOk = !isWordChar(spanLast) || !isWordChar(text[end]);
  return leftOk && rightOk;
}

function findNthOccurrence(
  haystack: string,
  needle: string,
  occurrence: number,
  requireWordBoundary: boolean,
): TextInterval | null {
  if (!needle) return null;
  let pos = 0;
  let foundCount = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) return null;
    const end = idx + needle.length;
    if (!requireWordBoundary || hasWordBoundaries(haystack, idx, end)) {
      foundCount += 1;
      if (foundCount === occurrence) {
        return { start: idx, end };
      }
    }
    pos = idx + 1;
  }
  return null;
}

export function resolveSpanIntervals(
  plainText: string,
  spans: readonly SpanRef[],
): Result<TextInterval[]> {
  if (spans.length === 0) {
    return {
      ok: false,
      error: {
        code: 'SPAN_MATCH_FAILED',
        message: 'No target spans provided.',
        retryable: true,
      },
    };
  }

  const normText = normalizeTypography(plainText);
  const lowerText = normText.toLowerCase();
  const intervals: TextInterval[] = [];

  for (const span of spans) {
    const normSpan = normalizeTypography(span.t);
    const n = Number.isInteger(span.n) && span.n >= 1 ? span.n : 1;
    if (!normSpan) {
      return {
        ok: false,
        error: {
          code: 'SPAN_MATCH_FAILED',
          message: 'Empty span text.',
          retryable: true,
        },
      };
    }

    // Priority 1: typography-normalized + word-boundary exact match
    let match = findNthOccurrence(normText, normSpan, n, true);

    // Priority 2: word-boundary case-insensitive match
    if (!match) {
      match = findNthOccurrence(lowerText, normSpan.toLowerCase(), n, true);
    }

    // Priority 3: relaxed match only when span starts or ends with non-word character
    const hasNonWordEdge = !isWordChar(normSpan[0]) || !isWordChar(normSpan[normSpan.length - 1]);
    if (!match && hasNonWordEdge) {
      match =
        findNthOccurrence(normText, normSpan, n, false) ??
        findNthOccurrence(lowerText, normSpan.toLowerCase(), n, false);
    }

    if (!match) {
      return {
        ok: false,
        error: {
          code: 'SPAN_MATCH_FAILED',
          message: `Cannot locate span "${normSpan}" (#${n}) in sentence.`,
          retryable: true,
          detail: normSpan,
        },
      };
    }
    intervals.push(match);
  }

  intervals.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < intervals.length; i += 1) {
    if (intervals[i]!.start < intervals[i - 1]!.end) {
      return {
        ok: false,
        error: {
          code: 'SPAN_MATCH_FAILED',
          message: 'Overlapping or duplicate spans detected.',
          retryable: true,
        },
      };
    }
  }

  return { ok: true, data: intervals };
}

export function compileHighlightedHtml(
  plainText: string,
  spans: readonly SpanRef[],
): Result<string> {
  const normText = normalizeTypography(plainText);
  const resolved = resolveSpanIntervals(normText, spans);
  if (!resolved.ok) return resolved;

  let cursor = 0;
  let html = '';
  for (const iv of resolved.data) {
    if (iv.start > cursor) {
      html += escapeHtml(normText.slice(cursor, iv.start));
    }
    html += `<mark class="wa-hl">${escapeHtml(normText.slice(iv.start, iv.end))}</mark>`;
    cursor = iv.end;
  }
  if (cursor < normText.length) {
    html += escapeHtml(normText.slice(cursor));
  }
  return { ok: true, data: html };
}

export function compileClozeText(
  plainText: string,
  spans: readonly SpanRef[],
  hint: string,
): Result<string> {
  if (spans.length === 0 || spans.length > 2) {
    return {
      ok: false,
      error: {
        code: 'SPAN_MATCH_FAILED',
        message: 'Cloze requires 1 to 2 non-overlapping spans.',
        retryable: true,
      },
    };
  }
  const normText = normalizeTypography(plainText);
  const resolved = resolveSpanIntervals(normText, spans);
  if (!resolved.ok) return resolved;

  const cleanHint = sanitizeClozePart(hint);
  let cursor = 0;
  let out = '';
  for (const iv of resolved.data) {
    if (iv.start > cursor) {
      out += escapeHtml(normText.slice(cursor, iv.start));
    }
    const piece = escapeHtml(sanitizeClozePart(normText.slice(iv.start, iv.end)));
    out += cleanHint ? `{{c1::${piece}::${escapeHtml(cleanHint)}}}` : `{{c1::${piece}}}`;
    cursor = iv.end;
  }
  if (cursor < normText.length) {
    out += escapeHtml(normText.slice(cursor));
  }
  return { ok: true, data: out };
}

function formatSourceMeta(ctx: SourceContext): string {
  const parts: string[] = [];
  if (ctx.sourceTitle.trim()) parts.push(sanitizePlainField(ctx.sourceTitle));
  if (ctx.sourceUrl.trim()) parts.push(sanitizePlainField(ctx.sourceUrl));
  return parts.join(' | ');
}

export interface CompiledVocabEntry {
  note: CompiledNote;
  itemIndex: number;
}

export interface CompileEnStudyResult {
  vocabNotes: CompiledNote[];
  vocabEntries: CompiledVocabEntry[];
  clozeNote: CompiledNote | null;
  errors: AppError[];
}

export function compileEnStudyNotes(
  rawSentence: string,
  payload: EnStudyLlmPayload,
  ctx: SourceContext,
  ipaByLemma: Readonly<Record<string, string>> = {},
): CompileEnStudyResult {
  const sentencePlain = sanitizePlainField(rawSentence);
  const groupTag = makeGroupTag(sentencePlain);
  const sourceMeta = formatSourceMeta(ctx);
  const vocabNotes: CompiledNote[] = [];
  const vocabEntries: CompiledVocabEntry[] = [];
  const errors: AppError[] = [];

  for (let idx = 0; idx < payload.items.length; idx += 1) {
    const item = payload.items[idx]!;
    const highlighted = compileHighlightedHtml(sentencePlain, item.sp);
    if (!highlighted.ok) {
      errors.push(highlighted.error);
      continue;
    }
    const targetDisplay = sanitizePlainField(item.k);
    const targetKey = makeTargetKey(targetDisplay, sentencePlain);
    const ipa = sanitizePlainField(ipaByLemma[targetDisplay.toLowerCase()] ?? '');
    const pos = sanitizePlainField(item.pos);
    const ipaPos = [ipa, pos].filter(Boolean).join(' · ');
    const grammarParts = [
      payload.gr ? `<p>${escapeHtml(normalizeTypography(payload.gr))}</p>` : '',
      item.ex
        ? `<p><strong>用法提示：</strong>${escapeHtml(normalizeTypography(item.ex))}</p>`
        : '',
    ].filter(Boolean);

    const note: CompiledNote = {
      id: targetKey,
      modelName: NOTE_TYPES.TSC,
      label: targetDisplay,
      sentencePlainForTts: sentencePlain,
      tags: ['withanki', 'withanki::en', groupTag],
      fields: {
        TargetKey: targetKey,
        TargetDisplay: targetDisplay,
        SentenceMarked: highlighted.data,
        SentencePlain: sentencePlain,
        MeaningContext: sanitizePlainField(item.m),
        IPA_POS: ipaPos,
        AudioSentence: '',
        GrammarNotes: grammarParts.join(''),
        SentenceTrans: sanitizePlainField(payload.tr),
        SourceMeta: sourceMeta,
      },
    };
    vocabNotes.push(note);
    vocabEntries.push({ note, itemIndex: idx });
  }

  let clozeNote: CompiledNote | null = null;
  if (payload.clz && payload.clz.sp.length > 0) {
    const clozeCompiled = compileClozeText(sentencePlain, payload.clz.sp, payload.clz.h);
    if (!clozeCompiled.ok) {
      errors.push(clozeCompiled.error);
    } else {
      const clozeKey = makeClozeKey(sentencePlain, payload.clz.sp);
      const detailsHtml = [
        payload.gr ? `<p>${escapeHtml(normalizeTypography(payload.gr))}</p>` : '',
        payload.tr ? `<p>${escapeHtml(normalizeTypography(payload.tr))}</p>` : '',
      ]
        .filter(Boolean)
        .join('');
      clozeNote = {
        id: clozeKey,
        modelName: NOTE_TYPES.GRAMMAR_CLOZE,
        label: `语法挖空: ${sanitizePlainField(payload.clz.h || '结构')}`,
        sentencePlainForTts: sentencePlain,
        tags: ['withanki', 'withanki::grammar', groupTag],
        fields: {
          ClozeKey: clozeKey,
          ClozeText: clozeCompiled.data,
          SentencePlain: sentencePlain,
          RuleSummary: sanitizePlainField(payload.clz.r),
          GrammarDetails: detailsHtml,
          AudioSentence: '',
          SourceMeta: sourceMeta,
        },
      };
    }
  }

  return { vocabNotes, vocabEntries, clozeNote, errors };
}

export interface CompiledPhraseEntry {
  note: CompiledNote;
  phraseIndex: number;
}

export interface CompileZhToEnResult {
  primaryNote: CompiledNote | null;
  phraseNotes: CompiledNote[];
  phraseEntries: CompiledPhraseEntry[];
  errors: AppError[];
}

const REGISTER_LABELS: Record<ZhToEnLlmPayload['reg'], string> = {
  casual: '口语地道 · casual',
  neutral: '自然地道 · neutral',
  formal: '正式地道 · formal',
};

export function compileZhToEnNotes(
  rawChinese: string,
  payload: ZhToEnLlmPayload,
  ctx: SourceContext,
): CompileZhToEnResult {
  const chinesePrompt = sanitizePlainField(rawChinese);
  const englishPlain = sanitizePlainField(payload.en);
  const sourceMeta = formatSourceMeta(ctx);
  const groupTag = makeGroupTag(englishPlain);
  const errors: AppError[] = [];

  if (!englishPlain) {
    return {
      primaryNote: null,
      phraseNotes: [],
      phraseEntries: [],
      errors: [
        {
          code: 'LLM_SCHEMA_INVALID',
          message: 'Generated English sentence is empty.',
          retryable: true,
        },
      ],
    };
  }

  let englishMarked = escapeHtml(englishPlain);
  const matchedHighlights: { t: string; n: number; m: string; hlHtml: string; idx: number }[] = [];
  for (let i = 0; i < payload.hl.length; i += 1) {
    const h = payload.hl[i]!;
    const singleRes = compileHighlightedHtml(englishPlain, [{ t: h.t, n: h.n }]);
    if (singleRes.ok) {
      matchedHighlights.push({ ...h, hlHtml: singleRes.data, idx: i });
    } else {
      errors.push(singleRes.error);
    }
  }
  if (matchedHighlights.length > 0) {
    const highlighted = compileHighlightedHtml(
      englishPlain,
      matchedHighlights.map((h) => ({ t: h.t, n: h.n })),
    );
    if (highlighted.ok) {
      englishMarked = highlighted.data;
    } else {
      errors.push(highlighted.error);
    }
  }

  const nuanceParts: string[] = [];
  if (payload.nu.trim()) {
    nuanceParts.push(`<p>${escapeHtml(normalizeTypography(payload.nu))}</p>`);
  }
  if (matchedHighlights.length > 0) {
    const itemsHtml = matchedHighlights
      .map(
        (h) =>
          `<li><strong>${escapeHtml(sanitizePlainField(h.t))}</strong>：${escapeHtml(sanitizePlainField(h.m))}</li>`,
      )
      .join('');
    nuanceParts.push(`<ul>${itemsHtml}</ul>`);
  }
  if (payload.alt?.trim()) {
    nuanceParts.push(
      `<p><strong>替换表达：</strong>${escapeHtml(sanitizePlainField(payload.alt))}</p>`,
    );
  }

  const sourceKey = makeZhToEnKey(chinesePrompt, englishPlain);
  const primaryNote: CompiledNote = {
    id: sourceKey,
    modelName: NOTE_TYPES.ZH_TO_EN,
    label: `中译地道英文: ${englishPlain.slice(0, 36)}`,
    sentencePlainForTts: englishPlain,
    tags: ['withanki', 'withanki::zh2en', groupTag],
    fields: {
      SourceKey: sourceKey,
      ChinesePrompt: chinesePrompt,
      RegisterHint: REGISTER_LABELS[payload.reg] ?? REGISTER_LABELS.neutral,
      EnglishMarked: englishMarked,
      SentencePlain: englishPlain,
      AudioSentence: '',
      NuanceNotes: nuanceParts.join(''),
      SourceMeta: sourceMeta,
    },
  };

  // Optional atomic TSC notes for each matched highlighted native phrase
  const phraseNotes: CompiledNote[] = [];
  const phraseEntries: CompiledPhraseEntry[] = [];
  for (const h of matchedHighlights) {
    const display = sanitizePlainField(h.t);
    const targetKey = makeTargetKey(display, englishPlain);
    const note: CompiledNote = {
      id: targetKey,
      modelName: NOTE_TYPES.TSC,
      label: display,
      sentencePlainForTts: englishPlain,
      tags: ['withanki', 'withanki::zh2en-phrase', groupTag],
      fields: {
        TargetKey: targetKey,
        TargetDisplay: display,
        SentenceMarked: h.hlHtml,
        SentencePlain: englishPlain,
        MeaningContext: sanitizePlainField(h.m),
        IPA_POS: 'expr.',
        AudioSentence: '',
        GrammarNotes: payload.nu ? `<p>${escapeHtml(normalizeTypography(payload.nu))}</p>` : '',
        SentenceTrans: chinesePrompt,
        SourceMeta: sourceMeta,
      },
    };
    phraseNotes.push(note);
    phraseEntries.push({ note, phraseIndex: h.idx });
  }

  return { primaryNote, phraseNotes, phraseEntries, errors };
}
