import {
  type AppError,
  type CompiledNote,
  type EnStudyLlmPayload,
  makeClozeKey,
  makeGroupTag,
  makeTargetKey,
  makeZhToEnKey,
  NOTE_TYPES,
  REGISTER_LABELS,
  type Result,
  type SourceContext,
  type SpanRef,
  type ZhToEnLlmPayload,
} from '../shared/contracts';
import { normalizeTypography } from './sentence';
import {
  compileHighlightedHtml,
  compileNonOverlappingHighlights,
  disambiguateKey,
  escapeClozeHtml,
  escapeHtml,
  formatSourceMeta,
  resolveSpanIntervals,
  sanitizePlainField,
  type TextInterval,
} from './text-match';

export {
  compileHighlightedHtml,
  escapeClozeHtml,
  escapeHtml,
  resolveSpanIntervals,
  sanitizePlainField,
  type TextInterval,
};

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

  const cleanHint = escapeClozeHtml(normalizeTypography(hint));
  let cursor = 0;
  let out = '';
  for (const iv of resolved.data) {
    if (iv.start > cursor) {
      out += escapeClozeHtml(normText.slice(cursor, iv.start));
    }
    const piece = escapeClozeHtml(normText.slice(iv.start, iv.end));
    out += cleanHint ? `{{c1::${piece}::${cleanHint}}}` : `{{c1::${piece}}}`;
    cursor = iv.end;
  }
  if (cursor < normText.length) {
    out += escapeClozeHtml(normText.slice(cursor));
  }
  return { ok: true, data: out };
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
  // Preserve `<`/`>` in sentenceNorm so span matching matches exact LLM spans (escapeHtml protects HTML output).
  const sentenceNorm = normalizeTypography(rawSentence);
  const groupTag = makeGroupTag(sentenceNorm);
  const sourceMeta = formatSourceMeta(ctx);
  const vocabNotes: CompiledNote[] = [];
  const vocabEntries: CompiledVocabEntry[] = [];
  const errors: AppError[] = [];
  const usedKeys = new Set<string>();

  for (let idx = 0; idx < payload.items.length; idx += 1) {
    const item = payload.items[idx]!;
    const highlighted = compileHighlightedHtml(sentenceNorm, item.sp);
    if (!highlighted.ok) {
      errors.push(highlighted.error);
      continue;
    }
    const targetDisplay = sanitizePlainField(item.k);
    const targetKey = disambiguateKey(makeTargetKey(targetDisplay, sentenceNorm), usedKeys);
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
      sentencePlainForTts: sentenceNorm,
      tags: ['withanki', 'withanki::en', groupTag],
      fields: {
        TargetKey: targetKey,
        TargetDisplay: targetDisplay,
        SentenceMarked: highlighted.data,
        SentencePlain: sentenceNorm,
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
    const clozeCompiled = compileClozeText(sentenceNorm, payload.clz.sp, payload.clz.h);
    if (!clozeCompiled.ok) {
      errors.push(clozeCompiled.error);
    } else {
      const clozeKey = makeClozeKey(sentenceNorm, payload.clz.sp);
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
        sentencePlainForTts: sentenceNorm,
        tags: ['withanki', 'withanki::grammar', groupTag],
        fields: {
          ClozeKey: clozeKey,
          ClozeText: clozeCompiled.data,
          SentencePlain: sentenceNorm,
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

export function compileZhToEnNotes(
  rawChinese: string,
  payload: ZhToEnLlmPayload,
  ctx: SourceContext,
): CompileZhToEnResult {
  const chinesePrompt = sanitizePlainField(rawChinese);
  const englishNorm = normalizeTypography(payload.en);
  const sourceMeta = formatSourceMeta(ctx);
  const groupTag = makeGroupTag(englishNorm);

  if (!englishNorm) {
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

  const { englishMarked, matched, errors } = compileNonOverlappingHighlights(
    englishNorm,
    payload.hl,
  );

  const nuanceParts: string[] = [];
  if (payload.nu.trim()) {
    nuanceParts.push(`<p>${escapeHtml(normalizeTypography(payload.nu))}</p>`);
  }
  if (matched.length > 0) {
    const itemsHtml = matched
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

  const sourceKey = makeZhToEnKey(chinesePrompt, englishNorm);
  const primaryNote: CompiledNote = {
    id: sourceKey,
    modelName: NOTE_TYPES.ZH_TO_EN,
    label: `中译地道英文: ${englishNorm.slice(0, 36)}`,
    sentencePlainForTts: englishNorm,
    tags: ['withanki', 'withanki::zh2en', groupTag],
    fields: {
      SourceKey: sourceKey,
      ChinesePrompt: chinesePrompt,
      RegisterHint: REGISTER_LABELS[payload.reg] ?? REGISTER_LABELS.neutral,
      EnglishMarked: englishMarked,
      SentencePlain: englishNorm,
      AudioSentence: '',
      NuanceNotes: nuanceParts.join(''),
      SourceMeta: sourceMeta,
    },
  };

  const phraseNotes: CompiledNote[] = [];
  const phraseEntries: CompiledPhraseEntry[] = [];
  const usedPhraseKeys = new Set<string>();
  for (const h of matched) {
    const display = sanitizePlainField(h.t);
    const targetKey = disambiguateKey(makeTargetKey(display, englishNorm), usedPhraseKeys);
    const note: CompiledNote = {
      id: targetKey,
      modelName: NOTE_TYPES.TSC,
      label: display,
      sentencePlainForTts: englishNorm,
      tags: ['withanki', 'withanki::zh2en-phrase', groupTag],
      fields: {
        TargetKey: targetKey,
        TargetDisplay: display,
        SentenceMarked: h.hlHtml,
        SentencePlain: englishNorm,
        MeaningContext: sanitizePlainField(h.m),
        IPA_POS: 'expr.',
        AudioSentence: '',
        GrammarNotes: payload.nu.trim()
          ? `<p>${escapeHtml(normalizeTypography(payload.nu))}</p>`
          : '',
        SentenceTrans: chinesePrompt,
        SourceMeta: sourceMeta,
      },
    };
    phraseNotes.push(note);
    phraseEntries.push({ note, phraseIndex: h.idx });
  }

  return { primaryNote, phraseNotes, phraseEntries, errors };
}
