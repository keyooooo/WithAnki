import type { StudyMode } from '../shared/contracts';
import { MAX_SELECTION_CHARS } from '../shared/ui-prefs';

const ABBREVIATIONS = new Set([
  'dr',
  'mr',
  'mrs',
  'ms',
  'prof',
  'sr',
  'jr',
  'st',
  'vs',
  'etc',
  'fig',
  'no',
  'vol',
  'inc',
  'ltd',
  'co',
  'e.g',
  'i.e',
  'u.s',
  'u.k',
  'u.n',
  'ph.d',
  'a.m',
  'p.m',
]);

const SENTENCE_ENDERS = new Set(['.', '!', '?', '。', '！', '？', '；', '\n']);
const TRAILING_CLOSERS = new Set(['"', "'", ')', ']', '”', '’', '）', '」', '》']);

export function normalizeTypography(text: string): string {
  return text
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/\u00A0/g, ' ')
    .replace(/[\r\t]+/g, ' ')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function detectStudyMode(text: string): StudyMode {
  const cjkMatches = text.match(/[\u4e00-\u9fff]/g) ?? [];
  const latinMatches = text.match(/[A-Za-z]/g) ?? [];
  const cjkCount = cjkMatches.length;
  const latinCount = latinMatches.length;
  const total = cjkCount + latinCount;
  if (total === 0) return 'en_study';
  if (cjkCount / total >= 0.25 || (cjkCount >= 4 && cjkCount > latinCount / 2)) {
    return 'zh_to_en';
  }
  return 'en_study';
}

function isSentenceBoundaryPeriod(text: string, idx: number): boolean {
  if (text[idx] !== '.') return true;
  const prev = idx > 0 ? text[idx - 1]! : '';
  const next = idx + 1 < text.length ? text[idx + 1]! : '';

  // Decimal numbers like 3.14
  if (/\d/.test(prev) && /\d/.test(next)) return false;
  // Ellipsis ...
  if (prev === '.' || next === '.') return false;
  // Initialisms like U.S.A. or e.g. where next char is a letter without space
  if (/[A-Za-z]/.test(next)) return false;

  // Check token immediately before the period (supports dotted abbreviations like e.g. or U.S.)
  let start = idx - 1;
  while (start >= 0 && /[A-Za-z.]/.test(text[start]!)) {
    start -= 1;
  }
  const token = text.slice(start + 1, idx).toLowerCase();
  if (ABBREVIATIONS.has(token)) return false;
  // Single capital initial like "J. K. Rowling"
  if (/^[a-z]$/.test(token) && idx > 0 && /[A-Z]/.test(text[idx - 1]!)) return false;
  return true;
}

export function extractSentenceAroundSelection(
  fullText: string,
  selectionStart: number,
  selectionEnd: number,
): string {
  if (!fullText.trim()) return '';
  const safeStart = Math.max(0, Math.min(selectionStart, fullText.length));
  const safeEnd = Math.max(safeStart, Math.min(selectionEnd, fullText.length));

  let left = safeStart;
  while (left > 0) {
    const ch = fullText[left - 1]!;
    if (SENTENCE_ENDERS.has(ch) && isSentenceBoundaryPeriod(fullText, left - 1)) {
      while (left < safeStart && TRAILING_CLOSERS.has(fullText[left]!)) {
        left += 1;
      }
      break;
    }
    left -= 1;
  }

  let right = safeEnd;
  while (right < fullText.length) {
    const ch = fullText[right]!;
    if (SENTENCE_ENDERS.has(ch) && isSentenceBoundaryPeriod(fullText, right)) {
      right += 1;
      while (right < fullText.length && TRAILING_CLOSERS.has(fullText[right]!)) {
        right += 1;
      }
      break;
    }
    right += 1;
  }

  return normalizeTypography(fullText.slice(left, right));
}

export interface ClampedSelectionResult {
  text: string;
  truncated: boolean;
}

export function clampSelectionLength(
  sentence: string,
  selectedText: string,
  maxChars: number = MAX_SELECTION_CHARS,
): ClampedSelectionResult {
  const normSentence = normalizeTypography(sentence);
  if (normSentence.length <= maxChars) {
    return { text: normSentence, truncated: false };
  }

  const normSelected = normalizeTypography(selectedText);
  let anchorStart = normSelected ? normSentence.indexOf(normSelected) : -1;
  if (anchorStart === -1 && normSelected) {
    anchorStart = normSentence.toLowerCase().indexOf(normSelected.toLowerCase());
  }
  const anchorCenter =
    anchorStart >= 0
      ? anchorStart + Math.floor(normSelected.length / 2)
      : Math.floor(normSentence.length / 2);

  let start = Math.max(0, anchorCenter - Math.floor(maxChars / 2));
  let end = Math.min(normSentence.length, start + maxChars);
  if (end - start < maxChars) {
    start = Math.max(0, end - maxChars);
  }

  // Avoid splitting Latin words at either boundary
  if (
    start > 0 &&
    /[A-Za-z0-9]/.test(normSentence[start - 1]!) &&
    /[A-Za-z0-9]/.test(normSentence[start]!)
  ) {
    const nextSpace = normSentence.indexOf(' ', start);
    if (nextSpace !== -1 && nextSpace < end - 10) {
      start = nextSpace + 1;
    }
  }
  if (
    end < normSentence.length &&
    /[A-Za-z0-9]/.test(normSentence[end - 1]!) &&
    /[A-Za-z0-9]/.test(normSentence[end]!)
  ) {
    const prevSpace = normSentence.lastIndexOf(' ', end);
    if (prevSpace > start + 10) {
      end = prevSpace;
    }
  }

  return {
    text: normSentence.slice(start, end).trim(),
    truncated: true,
  };
}
