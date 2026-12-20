import { sanitizePlainField } from './compiler';

const GLUE_WORDS = new Set([
  'a',
  'an',
  'the',
  'to',
  'of',
  'in',
  'on',
  'at',
  'by',
  'for',
  'is',
  'am',
  'are',
  'was',
  'were',
  'be',
  'it',
  'my',
  'your',
  'his',
  'her',
  'our',
  'its',
]);

function maskWord(word: string): string {
  if (word.length <= 2) return word;
  const blanks = '_'.repeat(Math.min(Math.max(word.length - 1, 2), 5));
  return `${word[0]}${blanks}`;
}

function maskPhrase(phrase: string): string {
  const words = phrase.match(/[A-Za-z]+/g) ?? [];
  const hasLongWord = words.some((w) => w.length >= 3);
  const hasContentWord = words.some((w) => w.length >= 3 && !GLUE_WORDS.has(w.toLowerCase()));
  return phrase.replace(/[A-Za-z]+/g, (word) => {
    if (hasContentWord && GLUE_WORDS.has(word.toLowerCase())) return word;
    if (!hasLongWord && word.length >= 2) return `${word[0]}_`;
    return maskWord(word);
  });
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9_]/.test(ch));
}

function findWordBoundedInterval(
  lowerText: string,
  lowerNeedle: string,
): { start: number; end: number } | null {
  if (!lowerNeedle) return null;
  const startsWord = isWordChar(lowerNeedle[0]);
  const endsWord = isWordChar(lowerNeedle[lowerNeedle.length - 1]);
  let pos = 0;
  while (pos <= lowerText.length - lowerNeedle.length) {
    const idx = lowerText.indexOf(lowerNeedle, pos);
    if (idx === -1) return null;
    const end = idx + lowerNeedle.length;
    const leftOk = !startsWord || !isWordChar(lowerText[idx - 1]);
    const rightOk = !endsWord || !isWordChar(lowerText[end]);
    if (leftOk && rightOk) return { start: idx, end };
    pos = idx + 1;
  }
  return null;
}

function applyMaskedRanges(clean: string, ranges: { start: number; end: number }[]): string {
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number }[] = [];
  for (const r of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && r.start <= prev.end) {
      prev.end = Math.max(prev.end, r.end);
    } else {
      merged.push({ ...r });
    }
  }
  let cursor = 0;
  let out = '';
  for (const r of merged) {
    out += clean.slice(cursor, r.start);
    out += maskPhrase(clean.slice(r.start, r.end));
    cursor = r.end;
  }
  out += clean.slice(cursor);
  return out;
}

function buildTopContentWordRanges(clean: string): { start: number; end: number }[] {
  const candidates: { start: number; end: number; len: number }[] = [];
  for (const m of clean.matchAll(/\b[A-Za-z]{4,}\b/g)) {
    if (m.index !== undefined && !GLUE_WORDS.has(m[0].toLowerCase())) {
      candidates.push({ start: m.index, end: m.index + m[0].length, len: m[0].length });
    }
  }
  candidates.sort((a, b) => b.len - a.len);
  return candidates.slice(0, 2).map(({ start, end }) => ({ start, end }));
}

/**
 * Deterministically builds a 0-token cued-recall scaffold for SceneSpeak (Card 2)
 * by masking target spoken chunk(s) to first-letter skeletons (e.g. "off the clock" -> "o__ the c____").
 */
export function buildSpeakCueHint(sentence: string, targetPhrases: readonly string[]): string {
  const clean = sanitizePlainField(sentence);
  if (!clean) return '';

  const expanded: string[] = [];
  for (const rawPhrase of targetPhrases) {
    const phrase = sanitizePlainField(rawPhrase);
    if (!phrase) continue;
    if (/\.{3}|…/.test(phrase)) {
      for (const part of phrase.split(/\.{3}|…/)) {
        const trimmed = part.trim();
        if (trimmed) expanded.push(trimmed);
      }
    } else {
      expanded.push(phrase);
    }
  }

  const lower = clean.toLowerCase();
  const ranges: { start: number; end: number }[] = [];
  for (const phrase of expanded) {
    const match = findWordBoundedInterval(lower, phrase.toLowerCase());
    if (match) ranges.push(match);
  }

  const out = ranges.length > 0 ? applyMaskedRanges(clean, ranges) : clean;
  if (out !== clean) return out;

  // Fallback: mask top 2 longest content words so SpeakCueHint never leaks the unmasked sentence.
  const fallbackRanges = buildTopContentWordRanges(clean);
  if (fallbackRanges.length === 0) return '';
  const fallbackOut = applyMaskedRanges(clean, fallbackRanges);
  return fallbackOut !== clean ? fallbackOut : '';
}
