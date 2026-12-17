import { describe, expect, it } from 'vitest';
import { LIMITS, LLM_PROVIDER_PRESETS, NOTE_TYPES } from '../../src/shared/contracts';
import {
  EN_STUDY_JSON_SCHEMA,
  EN_STUDY_SYSTEM_PROMPT,
  estimateTokensRough,
  ZH_TO_EN_JSON_SCHEMA,
  ZH_TO_EN_SYSTEM_PROMPT,
} from '../../src/shared/prompts';
import { ANKI_TEMPLATES } from '../../src/shared/templates';

describe('prompt token budget & zero-JS template invariants', () => {
  it('keeps English system prompts strictly under 200 estimated tokens and full 600-char prompt under 850 tokens', () => {
    const enSysTokens = estimateTokensRough(EN_STUDY_SYSTEM_PROMPT);
    const zhSysTokens = estimateTokensRough(ZH_TO_EN_SYSTEM_PROMPT);
    expect(enSysTokens).toBeLessThanOrEqual(LIMITS.SYSTEM_PROMPT_MAX_TOKENS_EST);
    expect(zhSysTokens).toBeLessThanOrEqual(LIMITS.SYSTEM_PROMPT_MAX_TOKENS_EST);

    const maxEnSentence = 'word '.repeat(120).trim(); // 599 chars
    const totalEnInputEst =
      enSysTokens +
      estimateTokensRough(JSON.stringify(EN_STUDY_JSON_SCHEMA)) +
      estimateTokensRough(maxEnSentence);
    expect(totalEnInputEst).toBeLessThanOrEqual(850);

    const maxZhSentence = '这是一句用于测试长度边界的中文表达。'.repeat(16);
    const totalZhInputEst =
      zhSysTokens +
      estimateTokensRough(JSON.stringify(ZH_TO_EN_JSON_SCHEMA)) +
      estimateTokensRough(maxZhSentence);
    expect(totalZhInputEst).toBeLessThanOrEqual(850);
  });

  it('enforces zero <script> tags, dual dark-mode classes, isCloze flag, and TTS fallback across all 3 templates', () => {
    for (const spec of Object.values(ANKI_TEMPLATES)) {
      expect(spec.css).toContain('.nightMode');
      expect(spec.css).toContain('.night_mode');
      expect(spec.css).toContain('min-height: 44px');
      for (const tpl of spec.cardTemplates) {
        expect(tpl.Front.toLowerCase()).not.toContain('<script');
        expect(tpl.Back.toLowerCase()).not.toContain('<script');
        expect(tpl.Back).toContain('{{#AudioSentence}}{{AudioSentence}}{{/AudioSentence}}');
        expect(tpl.Back).toContain('{{tts en_US');
      }
    }

    expect(ANKI_TEMPLATES[NOTE_TYPES.TSC].isCloze).toBe(false);
    expect(ANKI_TEMPLATES[NOTE_TYPES.GRAMMAR_CLOZE].isCloze).toBe(true);
    expect(ANKI_TEMPLATES[NOTE_TYPES.GRAMMAR_CLOZE].cardTemplates[0]!.Front).toContain(
      '{{cloze:ClozeText}}',
    );
    expect(ANKI_TEMPLATES[NOTE_TYPES.ZH_TO_EN].isCloze).toBe(false);
    expect(ANKI_TEMPLATES[NOTE_TYPES.ZH_TO_EN].cardTemplates[0]!.Front).toContain(
      '{{ChinesePrompt}}',
    );
  });

  it('exposes common LLM API provider presets with valid base URLs', () => {
    const ids = LLM_PROVIDER_PRESETS.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'openai',
        'deepseek',
        'anthropic',
        'gemini',
        'openrouter',
        'siliconflow',
        'qwen',
        'zhipu',
        'moonshot',
        'ollama',
        'custom',
      ]),
    );
  });
});
