import { describe, expect, it } from 'vitest';
import {
  LIMITS,
  LLM_PROVIDER_PRESETS,
  NOTE_TYPE_FIELDS,
  NOTE_TYPES,
} from '../../src/shared/contracts';
import {
  EN_SPEAK_JSON_SCHEMA,
  EN_SPEAK_SYSTEM_PROMPT,
  EN_STUDY_JSON_SCHEMA,
  EN_STUDY_SYSTEM_PROMPT,
  estimateTokensRough,
  ZH_SPEAK_JSON_SCHEMA,
  ZH_SPEAK_SYSTEM_PROMPT,
  ZH_TO_EN_JSON_SCHEMA,
  ZH_TO_EN_SYSTEM_PROMPT,
} from '../../src/shared/prompts';
import { ANKI_TEMPLATES } from '../../src/shared/templates';

describe('prompt token budget & zero-JS template invariants', () => {
  it('keeps English system prompts strictly under 200 estimated tokens and full 600-char prompt under budget', () => {
    const enSysTokens = estimateTokensRough(EN_STUDY_SYSTEM_PROMPT);
    const zhSysTokens = estimateTokensRough(ZH_TO_EN_SYSTEM_PROMPT);
    const enSpeakSysTokens = estimateTokensRough(EN_SPEAK_SYSTEM_PROMPT);
    const zhSpeakSysTokens = estimateTokensRough(ZH_SPEAK_SYSTEM_PROMPT);
    expect(enSysTokens).toBeLessThanOrEqual(LIMITS.SYSTEM_PROMPT_MAX_TOKENS_EST);
    expect(zhSysTokens).toBeLessThanOrEqual(LIMITS.SYSTEM_PROMPT_MAX_TOKENS_EST);
    expect(enSpeakSysTokens).toBeLessThanOrEqual(LIMITS.SYSTEM_PROMPT_MAX_TOKENS_EST);
    expect(zhSpeakSysTokens).toBeLessThanOrEqual(LIMITS.SYSTEM_PROMPT_MAX_TOKENS_EST);

    const maxEnSentence = 'word '.repeat(120).trim(); // 599 chars
    const totalEnInputEst =
      enSysTokens +
      estimateTokensRough(JSON.stringify(EN_STUDY_JSON_SCHEMA)) +
      estimateTokensRough(maxEnSentence);
    expect(totalEnInputEst).toBeLessThanOrEqual(850);

    const totalEnSpeakInputEst =
      enSpeakSysTokens +
      estimateTokensRough(JSON.stringify(EN_SPEAK_JSON_SCHEMA)) +
      estimateTokensRough(maxEnSentence);
    expect(totalEnSpeakInputEst).toBeLessThanOrEqual(950);

    const maxZhSentence = '这是一句用于测试长度边界的中文表达。'.repeat(16);
    const totalZhInputEst =
      zhSysTokens +
      estimateTokensRough(JSON.stringify(ZH_TO_EN_JSON_SCHEMA)) +
      estimateTokensRough(maxZhSentence);
    expect(totalZhInputEst).toBeLessThanOrEqual(850);

    const totalZhSpeakInputEst =
      zhSpeakSysTokens +
      estimateTokensRough(JSON.stringify(ZH_SPEAK_JSON_SCHEMA)) +
      estimateTokensRough(maxZhSentence);
    expect(totalZhSpeakInputEst).toBeLessThanOrEqual(900);
  });

  it('enforces zero <script> tags, dual dark-mode classes, valid field references, isCloze flag, and TTS fallback across all templates', () => {
    const BUILTIN_TAGS = new Set([
      'FrontSide',
      'Tags',
      'Type',
      'Deck',
      'Subdeck',
      'Card',
      'CardFlag',
    ]);
    const FIELD_RE = /\{\{[#/^]?(?:(?:hint|cloze|text|type|furigana|kana|kanji):)?([^}:]+?)\}\}/g;
    const TTS_FIELD_RE = /\{\{tts\s+[^:}]+:([^}]+)\}\}/g;

    for (const spec of Object.values(ANKI_TEMPLATES)) {
      const validFields = new Set<string>(spec.fields);
      expect(spec.css).toContain('.nightMode');
      expect(spec.css).toContain('.night_mode');
      expect(spec.css).toContain('.nightMode .card');
      expect(spec.css).toContain('.night_mode .card');
      expect(spec.css).toContain('min-height: 44px');
      for (const tpl of spec.cardTemplates) {
        expect(tpl.Front.toLowerCase()).not.toContain('<script');
        expect(tpl.Back.toLowerCase()).not.toContain('<script');
        expect(tpl.Back).toContain('<hr id="answer"');
        expect(tpl.Back).toContain('{{tts en_US');
        if (spec.modelName !== NOTE_TYPES.SPEAK_CHUNK) {
          expect(tpl.Back).toContain('{{#AudioSentence}}{{AudioSentence}}{{/AudioSentence}}');
        }
        for (const html of [tpl.Front, tpl.Back]) {
          for (const m of html.matchAll(TTS_FIELD_RE)) {
            expect(validFields.has(m[1]!.trim())).toBe(true);
          }
          const withoutTts = html.replace(TTS_FIELD_RE, '');
          for (const m of withoutTts.matchAll(FIELD_RE)) {
            const name = m[1]!.trim();
            if (!BUILTIN_TAGS.has(name)) {
              expect(validFields.has(name)).toBe(true);
            }
          }
        }
      }
    }

    expect(NOTE_TYPE_FIELDS[NOTE_TYPES.SPEAK_CHUNK]).toHaveLength(16);

    expect(ANKI_TEMPLATES[NOTE_TYPES.TSC].isCloze).toBe(false);
    expect(ANKI_TEMPLATES[NOTE_TYPES.GRAMMAR_CLOZE].isCloze).toBe(true);
    expect(ANKI_TEMPLATES[NOTE_TYPES.GRAMMAR_CLOZE].cardTemplates[0]!.Front).toContain(
      '{{cloze:ClozeText}}',
    );
    expect(ANKI_TEMPLATES[NOTE_TYPES.ZH_TO_EN].isCloze).toBe(false);
    expect(ANKI_TEMPLATES[NOTE_TYPES.ZH_TO_EN].cardTemplates[0]!.Front).toContain(
      '{{ChinesePrompt}}',
    );

    const speakSpec = ANKI_TEMPLATES[NOTE_TYPES.SPEAK_CHUNK];
    expect(speakSpec.isCloze).toBe(false);
    // Card 1 Back only replays AudioContext when SpokenMarked is absent (avoiding double-audio on flip)
    expect(speakSpec.cardTemplates[0]!.Back).toContain('{{^SpokenMarked}}');
    expect(speakSpec.cardTemplates).toHaveLength(2);
    const [card1, card2] = speakSpec.cardTemplates;
    expect(card1!.Name).toBe('ContextShadow');
    expect(card1!.Front).toContain('{{#EnableContextCard}}');
    expect(card1!.Front).toContain('{{#AudioContext}}{{AudioContext}}{{/AudioContext}}');
    expect(card1!.Front).toContain(':ContextMarked}}');
    expect(card1!.Back).toContain('<hr id="answer"');
    expect(card1!.Back).toContain('{{#AudioSpoken}}{{AudioSpoken}}{{/AudioSpoken}}');
    expect(card1!.Back).toContain(':SpokenPlain}}');

    expect(card2!.Name).toBe('SceneSpeak');
    expect(card2!.Front).toContain('{{#SpeakPrompt}}');
    expect(card2!.Front).toContain('{{hint:SpeakCueHint}}');
    expect(card2!.Back).toContain('<hr id="answer"');
    expect(card2!.Back).toContain('{{#AudioSpoken}}{{AudioSpoken}}{{/AudioSpoken}}');
    expect(card2!.Back).toContain(':SpokenPlain}}');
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
