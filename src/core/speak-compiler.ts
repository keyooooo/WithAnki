import {
  type AppError,
  type CompiledNote,
  type EnStudyLlmPayload,
  makeGroupTag,
  makeTargetKey,
  makeZhToEnKey,
  NOTE_TYPES,
  type SourceContext,
  type ZhToEnLlmPayload,
} from '../shared/contracts';
import {
  type CompiledPhraseEntry,
  type CompiledVocabEntry,
  type CompileEnStudyResult,
  type CompileZhToEnResult,
  compileHighlightedHtml,
  escapeHtml,
  sanitizePlainField,
} from './compiler';
import { normalizeTypography } from './sentence';
import { buildSpeakCueHint } from './speak-cue';

export { buildSpeakCueHint } from './speak-cue';

function truncateAtWord(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const cut = text.slice(0, maxLen);
  const spaceIdx = cut.lastIndexOf(' ');
  const safe = spaceIdx > Math.floor(maxLen * 0.5) ? cut.slice(0, spaceIdx) : cut;
  return `${safe.trimEnd()}…`;
}

function formatSourceMeta(ctx: SourceContext): string {
  const parts: string[] = [];
  if (ctx.sourceTitle.trim()) parts.push(sanitizePlainField(ctx.sourceTitle));
  if (ctx.sourceUrl.trim()) parts.push(sanitizePlainField(ctx.sourceUrl));
  return parts.join(' | ');
}

function highlightChunkInSpoken(
  spokenPlain: string,
  chunk: string,
  fallbackTexts: string[],
): string {
  const cleanFallbacks = fallbackTexts.map((s) => s.trim()).filter(Boolean);
  // 1. Discontinuous spans from the original sentence (e.g. ["take", "for granted"]) — match all together first.
  if (cleanFallbacks.length > 1) {
    const multi = compileHighlightedHtml(
      spokenPlain,
      cleanFallbacks.map((t) => ({ t, n: 1 })),
    );
    if (multi.ok) return multi.data;
  }
  // 2. Discontinuous chunk headword split by "..." or "…" (e.g. "take ... for granted").
  if (/\.{3}|…/.test(chunk)) {
    const parts = chunk
      .split(/\.{3}|…/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      const res = compileHighlightedHtml(
        spokenPlain,
        parts.map((t) => ({ t, n: 1 })),
      );
      if (res.ok) return res.data;
    }
  }
  // 3. Exact chunk or individual fallback spans.
  const tryOrder = [chunk.trim(), ...cleanFallbacks].filter(Boolean);
  for (const candidate of tryOrder) {
    const res = compileHighlightedHtml(spokenPlain, [{ t: candidate, n: 1 }]);
    if (res.ok) return res.data;
  }
  return escapeHtml(spokenPlain);
}

const REG_LABELS: Record<ZhToEnLlmPayload['reg'], string> = {
  casual: '口语 casual',
  neutral: '自然 neutral',
  formal: '正式 formal',
};

export function compileSpeakChunkEnNotes(
  rawSentence: string,
  payload: EnStudyLlmPayload,
  ctx: SourceContext,
  ipaByLemma: Readonly<Record<string, string>> = {},
  speakCardEnabled: Readonly<Record<number, boolean>> = {},
): CompileEnStudyResult {
  const contextPlain = sanitizePlainField(rawSentence);
  const groupTag = makeGroupTag(contextPlain);
  const sourceMeta = formatSourceMeta(ctx);
  const vocabNotes: CompiledNote[] = [];
  const vocabEntries: CompiledVocabEntry[] = [];
  const errors: AppError[] = [];

  for (let idx = 0; idx < payload.items.length; idx += 1) {
    const item = payload.items[idx]!;
    const contextHl = compileHighlightedHtml(contextPlain, item.sp);
    if (!contextHl.ok) {
      errors.push(contextHl.error);
      continue;
    }
    const chunkDisplay = sanitizePlainField(item.k);
    const chunkKey = makeTargetKey(chunkDisplay, contextPlain);
    const ipa = sanitizePlainField(ipaByLemma[chunkDisplay.toLowerCase()] ?? '');
    const soundTip = [ipa, sanitizePlainField(item.snd ?? '')].filter(Boolean).join(' · ');
    const rawSpeakPrompt = sanitizePlainField(item.spkZh ?? '');
    const enableSpeak = speakCardEnabled[idx] ?? Boolean(rawSpeakPrompt);
    const speakPrompt = enableSpeak ? rawSpeakPrompt || sanitizePlainField(payload.tr) : '';
    // When force-enabling Card 2 without a dedicated spkZh, align Card 2 Back & Hint with contextPlain (payload.tr).
    const alignToContext = enableSpeak && !rawSpeakPrompt && Boolean(speakPrompt);
    const spokenPlain = alignToContext
      ? contextPlain
      : sanitizePlainField(item.spk ?? '') || contextPlain;
    const spokenMarked =
      spokenPlain === contextPlain
        ? contextHl.data
        : highlightChunkInSpoken(
            spokenPlain,
            chunkDisplay,
            item.sp.map((s) => s.t),
          );
    const speakCueHint = speakPrompt
      ? buildSpeakCueHint(spokenPlain, [chunkDisplay, ...item.sp.map((s) => s.t)])
      : '';

    const nuanceParts = [
      item.alt?.trim()
        ? `<p><strong>替换说法：</strong>${escapeHtml(sanitizePlainField(item.alt))}</p>`
        : '',
      item.ex?.trim() ? `<p>${escapeHtml(normalizeTypography(item.ex))}</p>` : '',
      payload.gr?.trim() ? `<p>${escapeHtml(normalizeTypography(payload.gr))}</p>` : '',
    ].filter(Boolean);

    const note: CompiledNote = {
      id: chunkKey,
      modelName: NOTE_TYPES.SPEAK_CHUNK,
      label: chunkDisplay,
      sentencePlainForTts: spokenPlain,
      contextSentenceForTts: contextPlain,
      tags: ['withanki', 'withanki::speak-v2', groupTag],
      fields: {
        ChunkKey: chunkKey,
        EnableContextCard: '1',
        SceneTag: sanitizePlainField(item.sc ?? '') || '语境口语',
        ChunkDisplay: chunkDisplay,
        SoundTip: soundTip,
        MeaningSimple: sanitizePlainField(item.m),
        ContextMarked: contextHl.data,
        ContextTrans: sanitizePlainField(payload.tr),
        SpeakPrompt: speakPrompt,
        SpeakCueHint: speakCueHint,
        SpokenMarked: spokenMarked,
        SpokenPlain: spokenPlain,
        AudioContext: '',
        AudioSpoken: '',
        AltAndNuance: nuanceParts.join(''),
        SourceMeta: sourceMeta,
      },
    };
    vocabNotes.push(note);
    vocabEntries.push({ note, itemIndex: idx });
  }

  return { vocabNotes, vocabEntries, clozeNote: null, errors };
}

export function compileSpeakChunkZhNotes(
  rawChinese: string,
  payload: ZhToEnLlmPayload,
  ctx: SourceContext,
  enableContextOnPrimary = false,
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
  const matched: { t: string; n: number; m: string; hlHtml: string; idx: number }[] = [];
  for (let i = 0; i < payload.hl.length; i += 1) {
    const h = payload.hl[i]!;
    const single = compileHighlightedHtml(englishPlain, [{ t: h.t, n: h.n }]);
    if (single.ok) matched.push({ ...h, hlHtml: single.data, idx: i });
    else errors.push(single.error);
  }
  if (matched.length > 0) {
    const combined = compileHighlightedHtml(
      englishPlain,
      matched.map((h) => ({ t: h.t, n: h.n })),
    );
    if (combined.ok) englishMarked = combined.data;
    else errors.push(combined.error);
  }

  const sceneParts = [
    sanitizePlainField(payload.sc ?? ''),
    REG_LABELS[payload.reg] ?? REG_LABELS.neutral,
  ].filter(Boolean);
  const sceneTag = sceneParts.join(' · ');

  const nuanceParts: string[] = [];
  if (payload.alt?.trim()) {
    nuanceParts.push(
      `<p><strong>替换说法：</strong>${escapeHtml(sanitizePlainField(payload.alt))}</p>`,
    );
  }
  if (payload.nu.trim()) {
    nuanceParts.push(`<p>${escapeHtml(normalizeTypography(payload.nu))}</p>`);
  }
  if (matched.length > 0) {
    const listHtml = matched
      .map(
        (h) =>
          `<li><strong>${escapeHtml(sanitizePlainField(h.t))}</strong>：${escapeHtml(sanitizePlainField(h.m))}</li>`,
      )
      .join('');
    nuanceParts.push(`<ul>${listHtml}</ul>`);
  }

  const chunkDisplay =
    matched.map((h) => sanitizePlainField(h.t)).join(' · ') || truncateAtWord(englishPlain, 36);
  const meaningSimple = matched.map((h) => sanitizePlainField(h.m)).join('；') || chinesePrompt;
  const sourceKey = makeZhToEnKey(chinesePrompt, englishPlain);
  // Guarantee Anki generates at least 1 card even if rawChinese stripped to empty.
  const enableContextFlag = enableContextOnPrimary || !chinesePrompt ? '1' : '';

  const primaryNote: CompiledNote = {
    id: sourceKey,
    modelName: NOTE_TYPES.SPEAK_CHUNK,
    label: `场景开口: ${truncateAtWord(englishPlain, 36)}`,
    sentencePlainForTts: englishPlain,
    contextSentenceForTts: englishPlain,
    tags: ['withanki', 'withanki::speak-v2', 'withanki::zh2en', groupTag],
    fields: {
      ChunkKey: sourceKey,
      EnableContextCard: enableContextFlag,
      SceneTag: sceneTag,
      ChunkDisplay: chunkDisplay,
      SoundTip: sanitizePlainField(payload.snd ?? ''),
      MeaningSimple: meaningSimple,
      ContextMarked: englishMarked,
      ContextTrans: chinesePrompt,
      SpeakPrompt: chinesePrompt,
      SpeakCueHint: buildSpeakCueHint(
        englishPlain,
        matched.map((h) => h.t),
      ),
      SpokenMarked: englishMarked,
      SpokenPlain: englishPlain,
      AudioContext: '',
      AudioSpoken: '',
      AltAndNuance: nuanceParts.join(''),
      SourceMeta: sourceMeta,
    },
  };

  const phraseNotes: CompiledNote[] = [];
  const phraseEntries: CompiledPhraseEntry[] = [];
  for (const h of matched) {
    const display = sanitizePlainField(h.t);
    const key = makeTargetKey(display, englishPlain);
    const note: CompiledNote = {
      id: key,
      modelName: NOTE_TYPES.SPEAK_CHUNK,
      label: display,
      sentencePlainForTts: englishPlain,
      contextSentenceForTts: englishPlain,
      tags: ['withanki', 'withanki::speak-v2', 'withanki::zh2en-phrase', groupTag],
      fields: {
        ChunkKey: key,
        EnableContextCard: '1',
        SceneTag: sceneTag,
        ChunkDisplay: display,
        SoundTip: sanitizePlainField(payload.snd ?? ''),
        MeaningSimple: sanitizePlainField(h.m),
        ContextMarked: h.hlHtml,
        ContextTrans: chinesePrompt,
        SpeakPrompt: '',
        SpeakCueHint: '',
        SpokenMarked: h.hlHtml,
        SpokenPlain: englishPlain,
        AudioContext: '',
        AudioSpoken: '',
        AltAndNuance: payload.nu.trim()
          ? `<p>${escapeHtml(normalizeTypography(payload.nu))}</p>`
          : '',
        SourceMeta: sourceMeta,
      },
    };
    phraseNotes.push(note);
    phraseEntries.push({ note, phraseIndex: h.idx });
  }

  return { primaryNote, phraseNotes, phraseEntries, errors };
}
