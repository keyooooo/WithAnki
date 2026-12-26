import type {
  AppError,
  Result,
  SourceContext,
  SpanRef,
  ZhToEnHighlightItem,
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

/**
 * Escapes HTML and Anki Cloze syntax delimiters (`{`, `}`, `:`) into numeric entities.
 * Anki parses `{{c1::...}}` before HTML decoding, so entities prevent syntax collisions
 * while rendering the exact original punctuation in Anki and CardPreview.
 */
export function escapeClozeHtml(input: string): string {
  return escapeHtml(input).replace(/\{/g, '&#123;').replace(/\}/g, '&#125;').replace(/:/g, '&#58;');
}

export function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

export function hasWordBoundaries(text: string, start: number, end: number): boolean {
  const spanFirst = text[start];
  const spanLast = text[end - 1];
  const leftOk = !isWordChar(spanFirst) || !isWordChar(text[start - 1]);
  const rightOk = !isWordChar(spanLast) || !isWordChar(text[end]);
  return leftOk && rightOk;
}

export function findNthOccurrence(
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

    let match = findNthOccurrence(normText, normSpan, n, true);
    if (!match) {
      match = findNthOccurrence(lowerText, normSpan.toLowerCase(), n, true);
    }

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

export function renderIntervalsHtml(normText: string, intervals: readonly TextInterval[]): string {
  let cursor = 0;
  let html = '';
  for (const iv of intervals) {
    if (iv.start > cursor) {
      html += escapeHtml(normText.slice(cursor, iv.start));
    }
    html += `<mark class="wa-hl">${escapeHtml(normText.slice(iv.start, iv.end))}</mark>`;
    cursor = iv.end;
  }
  if (cursor < normText.length) {
    html += escapeHtml(normText.slice(cursor));
  }
  return html;
}

export function compileHighlightedHtml(
  plainText: string,
  spans: readonly SpanRef[],
): Result<string> {
  const normText = normalizeTypography(plainText);
  const resolved = resolveSpanIntervals(normText, spans);
  if (!resolved.ok) return resolved;
  return { ok: true, data: renderIntervalsHtml(normText, resolved.data) };
}

export interface MatchedHighlight extends ZhToEnHighlightItem {
  hlHtml: string;
  idx: number;
}

/**
 * Resolves `zh_to_en` highlight entries individually and builds combined highlight HTML
 * by keeping non-overlapping intervals (preferring longer/earlier phrases) instead of
 * dropping every highlight when two phrases overlap.
 */
export function compileNonOverlappingHighlights(
  englishPlain: string,
  highlights: readonly ZhToEnHighlightItem[],
): { englishMarked: string; matched: MatchedHighlight[]; errors: AppError[] } {
  const normText = normalizeTypography(englishPlain);
  const matched: MatchedHighlight[] = [];
  const errors: AppError[] = [];
  const resolvedPairs: { interval: TextInterval; len: number; idx: number }[] = [];

  for (let i = 0; i < highlights.length; i += 1) {
    const h = highlights[i]!;
    const ivRes = resolveSpanIntervals(normText, [{ t: h.t, n: h.n }]);
    if (ivRes.ok) {
      const iv = ivRes.data[0]!;
      matched.push({ ...h, hlHtml: renderIntervalsHtml(normText, [iv]), idx: i });
      resolvedPairs.push({ interval: iv, len: iv.end - iv.start, idx: i });
    } else {
      errors.push(ivRes.error);
    }
  }

  if (resolvedPairs.length === 0) {
    return { englishMarked: escapeHtml(normText), matched, errors };
  }

  // Prefer longer phrases first, then earlier start; drop overlapping shorter sub-spans.
  const ranked = [...resolvedPairs].sort(
    (a, b) => b.len - a.len || a.interval.start - b.interval.start || a.idx - b.idx,
  );
  const kept: TextInterval[] = [];
  for (const item of ranked) {
    const overlaps = kept.some((k) => item.interval.start < k.end && item.interval.end > k.start);
    if (!overlaps) kept.push(item.interval);
  }
  kept.sort((a, b) => a.start - b.start);

  return { englishMarked: renderIntervalsHtml(normText, kept), matched, errors };
}

export function formatSourceMeta(ctx: SourceContext): string {
  const parts: string[] = [];
  if (ctx.sourceTitle.trim()) parts.push(sanitizePlainField(ctx.sourceTitle));
  if (ctx.sourceUrl.trim()) parts.push(sanitizePlainField(ctx.sourceUrl));
  return parts.join(' | ');
}

export function disambiguateKey(baseKey: string, usedKeys: Set<string>): string {
  if (!usedKeys.has(baseKey)) {
    usedKeys.add(baseKey);
    return baseKey;
  }
  let suffix = 2;
  while (usedKeys.has(`${baseKey} (${suffix})`)) {
    suffix += 1;
  }
  const unique = `${baseKey} (${suffix})`;
  usedKeys.add(unique);
  return unique;
}
