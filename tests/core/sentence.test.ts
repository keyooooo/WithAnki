import { describe, expect, it } from 'vitest';
import {
  clampSelectionLength,
  detectStudyMode,
  extractSentenceAroundSelection,
  normalizeTypography,
} from '../../src/core/sentence';

describe('sentence normalization, mode detection, extraction, and clamping', () => {
  it('normalizes curly quotes, non-breaking spaces, and newlines', () => {
    expect(normalizeTypography('It\u2019s\u00A0a\t\u201Cgreat\u201D\n\nday.')).toBe(
      'It\'s a "great" day.',
    );
  });

  it('auto-detects English study vs Chinese-to-English mode', () => {
    expect(detectStudyMode('We should never take good health for granted.')).toBe('en_study');
    expect(detectStudyMode('这件事说起来容易，做起来难。')).toBe('zh_to_en');
    expect(detectStudyMode('这个 bug 我暂时复现不了，你能帮我看看吗？')).toBe('zh_to_en');
    expect(detectStudyMode('The API returns 403 Forbidden.')).toBe('en_study');
  });

  it('expands a single selected word to full English sentence without splitting abbreviations or decimals', () => {
    const paragraph =
      'First sentence. Dr. Smith moved to the U.S. in 2024, e.g. paying $3.14 for coffee, and took his luck for granted. Last sentence.';
    const idx = paragraph.indexOf('granted');
    const extracted = extractSentenceAroundSelection(paragraph, idx, idx + 'granted'.length);
    expect(extracted).toBe(
      'Dr. Smith moved to the U.S. in 2024, e.g. paying $3.14 for coffee, and took his luck for granted.',
    );
  });

  it('expands Chinese selection cleanly using Chinese sentence punctuation', () => {
    const paragraph = '第一句话很简单。这件事我心里一直没底，怕到时候出岔子。第三句话结束。';
    const idx = paragraph.indexOf('心里一直没底');
    const extracted = extractSentenceAroundSelection(paragraph, idx, idx + 6);
    expect(extracted).toBe('这件事我心里一直没底，怕到时候出岔子。');
  });

  it('symmetrically clamps >600-char text around the user selection without splitting words', () => {
    const prefix = 'alpha '.repeat(80); // 480 chars
    const target = 'quintessential';
    const suffix = ' omega'.repeat(80); // 480 chars
    const longText = `${prefix}${target}${suffix}`;
    const result = clampSelectionLength(longText, target, 200);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(200);
    expect(result.text).toContain(target);
    expect(result.text.startsWith('lpha')).toBe(false);
    expect(result.text.endsWith('omeg')).toBe(false);
  });

  it('does not leave orphan leading closing quotes when selecting a sentence right after a quoted sentence', () => {
    const en = 'He said "Hello." Then he left.';
    expect(extractSentenceAroundSelection(en, en.indexOf('Then'), en.indexOf('Then') + 4)).toBe(
      'Then he left.',
    );
    const zh = '他说：“你好。”然后走了。';
    expect(extractSentenceAroundSelection(zh, zh.indexOf('然后'), zh.indexOf('然后') + 2)).toBe(
      '然后走了。',
    );
  });
});
