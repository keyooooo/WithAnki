import {
  type AppError,
  type CompiledNote,
  type EnStudyLlmPayload,
  makeGroupTag,
  makeTargetKey,
  makeZhToEnKey,
  NOTE_TYPES,
  REGISTER_LABELS,
  type SourceContext,
  type ZhToEnLlmPayload,
} from '../shared/contracts';
import type {
  CompiledPhraseEntry,
  CompiledVocabEntry,
  CompileEnStudyResult,
  CompileZhToEnResult,
} from './compiler';
import { normalizeTypography } from './sentence';
import { buildSpeakCueHint } from './speak-cue';
import {
  compileHighlightedHtml,
  compileNonOverlappingHighlights,
  disambiguateKey,
  escapeHtml,
  formatSourceMeta,
  sanitizePlainField,
} from './text-match';

export { buildSpeakCueHint } from './speak-cue';

function truncateAtWord(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const cut = text.slice(0, maxLen);
  const spaceIdx = cut.lastIndexOf(' ');
  const safe = spaceIdx > Math.floor(maxLen * 0.5) ? cut.slice(0, spaceIdx) : cut;
  return `${safe.trimEnd()}…`;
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

export function compileSpeakChunkEnNotes(
  rawSentence: string,
  payload: EnStudyLlmPayload,
  ctx: SourceContext,
  ipaByLemma: Readonly<Record<string, string>> = {},
  speakCardEnabled: Readonly<Record<number, boolean>> = {},
): CompileEnStudyResult {
  // Preserve `<`/`>` in contextNorm so span matching aligns with exact LLM spans.
  const contextNorm = normalizeTypography(rawSentence);
  const groupTag = makeGroupTag(contextNorm);
  const sourceMeta = formatSourceMeta(ctx);
  const vocabNotes: CompiledNote[] = [];
  const vocabEntries: CompiledVocabEntry[] = [];
  const errors: AppError[] = [];
  const usedKeys = new Set<string>();

  for (let idx = 0; idx < payload.items.length; idx += 1) {
    const item = payload.items[idx]!;
    const contextHl = compileHighlightedHtml(contextNorm, item.sp);
    if (!contextHl.ok) {
      errors.push(contextHl.error);
      continue;
    }
    const chunkDisplay = sanitizePlainField(item.k);
    const chunkKey = disambiguateKey(makeTargetKey(chunkDisplay, contextNorm), usedKeys);
    const ipa = sanitizePlainField(ipaByLemma[chunkDisplay.toLowerCase()] ?? '');
    const soundTip = [ipa, sanitizePlainField(item.snd ?? '')].filter(Boolean).join(' · ');
    const rawSpeakPrompt = sanitizePlainField(item.spkZh ?? '');
    const enableSpeak = speakCardEnabled[idx] ?? Boolean(rawSpeakPrompt);
    const speakPrompt = enableSpeak ? rawSpeakPrompt || sanitizePlainField(payload.tr) : '';
    // When force-enabling Card 2 without a dedicated spkZh, align Card 2 Back & Hint with contextNorm (payload.tr).
    const alignToContext = enableSpeak && !rawSpeakPrompt && Boolean(speakPrompt);
    const customSpoken = normalizeTypography(item.spk ?? '');
    const spokenPlain = alignToContext ? contextNorm : customSpoken || contextNorm;
    // Avoid duplicating ContextMarked inside Card 1 Back echo box when Card 2 is OFF and no distinct spoken sentence exists.
    const spokenMarked =
      spokenPlain === contextNorm
        ? speakPrompt
          ? contextHl.data
          : ''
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
      contextSentenceForTts: contextNorm,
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

  const sceneParts = [
    sanitizePlainField(payload.sc ?? ''),
    REGISTER_LABELS[payload.reg] ?? REGISTER_LABELS.neutral,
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
    matched.map((h) => sanitizePlainField(h.t)).join(' · ') || truncateAtWord(englishNorm, 36);
  const meaningSimple = matched.map((h) => sanitizePlainField(h.m)).join('；') || chinesePrompt;
  const sourceKey = makeZhToEnKey(chinesePrompt, englishNorm);
  // Guarantee Anki generates at least 1 card even if rawChinese stripped to empty.
  const enableContextFlag = enableContextOnPrimary || !chinesePrompt ? '1' : '';

  const primaryNote: CompiledNote = {
    id: sourceKey,
    modelName: NOTE_TYPES.SPEAK_CHUNK,
    label: `场景开口: ${truncateAtWord(englishNorm, 36)}`,
    sentencePlainForTts: englishNorm,
    contextSentenceForTts: englishNorm,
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
        englishNorm,
        matched.map((h) => h.t),
      ),
      SpokenMarked: englishMarked,
      SpokenPlain: englishNorm,
      AudioContext: '',
      AudioSpoken: '',
      AltAndNuance: nuanceParts.join(''),
      SourceMeta: sourceMeta,
    },
  };

  const phraseNotes: CompiledNote[] = [];
  const phraseEntries: CompiledPhraseEntry[] = [];
  const usedPhraseKeys = new Set<string>();
  for (const h of matched) {
    const display = sanitizePlainField(h.t);
    const key = disambiguateKey(makeTargetKey(display, englishNorm), usedPhraseKeys);
    const note: CompiledNote = {
      id: key,
      modelName: NOTE_TYPES.SPEAK_CHUNK,
      label: display,
      sentencePlainForTts: englishNorm,
      contextSentenceForTts: englishNorm,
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
        // Card 1 only for phrase cards; keep SpokenMarked empty so Card 1 Back doesn't echo ContextMarked twice.
        SpokenMarked: '',
        SpokenPlain: englishNorm,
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
