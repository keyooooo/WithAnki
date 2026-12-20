import { describe, expect, it } from 'vitest';
import {
  buildSpeakCueHint,
  compileSpeakChunkEnNotes,
  compileSpeakChunkZhNotes,
} from '../../src/core/speak-compiler';
import {
  type EnStudyLlmPayload,
  NOTE_TYPES,
  type ZhToEnLlmPayload,
} from '../../src/shared/contracts';

const CTX = { sourceTitle: 'Tech Blog', sourceUrl: 'https://example.com/post' };

describe('speak-compiler (WithAnki_SpeakChunk_v2)', () => {
  it('respects word boundaries, merges overlapping chunks, expands discontinuous chunks, and masks short-word chunks', () => {
    expect(buildSpeakCueHint("I'm off the clock after six.", ['off the clock'])).toBe(
      "I'm o__ the c____ after six.",
    );
    // Word-boundary safety: never corrupts unrelated words like "mistake" or "friend"
    expect(buildSpeakCueHint("Don't mistake it — take your time.", ['take'])).toBe(
      "Don't mistake it — t___ your time.",
    );
    expect(buildSpeakCueHint('My friend is at the end of his rope.', ['end'])).toBe(
      'My friend is at the e__ of his rope.',
    );
    // Overlapping ranges merge to the full longer phrase
    expect(buildSpeakCueHint('The plane will take off soon.', ['take', 'take off'])).toBe(
      'The plane will t___ o__ soon.',
    );
    expect(buildSpeakCueHint('We are running out of time.', ['run', 'running out'])).toBe(
      'We are r_____ o__ of time.',
    );
    // Discontinuous "..." chunk expands even when original sentence span was inflected ("took")
    expect(
      buildSpeakCueHint("Don't take your health for granted.", [
        'take ... for granted',
        'took',
        'for granted',
      ]),
    ).toBe("Don't t___ your health for g_____.");
    // All-short-word chunks still mask instead of leaking the complete unmasked sentence
    expect(buildSpeakCueHint('What are you up to?', ['up to'])).toBe('What are you u_ t_?');
    // Fallback when exact phrase is absent: masks top 2 longest content words
    expect(buildSpeakCueHint("Let's figure out what really happened.", ['nonexistent'])).toBe(
      "Let's f_____ out what really h_____.",
    );
    expect(buildSpeakCueHint('', ['anything'])).toBe('');
  });

  it('compiles EN sentence into SpeakChunk v2 notes, aligns Card 2 fallback to context sentence, and escapes HTML', () => {
    const sentence = 'We often take our health for granted until something unexpected happens.';
    const payload: EnStudyLlmPayload = {
      tr: '我们常常把健康当成理所当然，直到意外发生。',
      gr: '日常提醒对方珍惜的常见句型 <script>alert(1)</script>',
      items: [
        {
          k: 'take ... for granted',
          pos: 'phr.',
          m: '把……当成理所当然',
          sp: [
            { t: 'take', n: 1 },
            { t: 'for granted', n: 1 },
          ],
          ex: '常用于提醒珍惜 <b>tip</b>',
          sc: '日常聊天',
          snd: 'for 弱读 /fər/，granted 重音在首音节',
          spk: "Don't take your health for granted.",
          spkZh: '提醒朋友别把健康当成理所当然',
          alt: 'appreciate <what> you have',
        },
        {
          k: 'unexpected',
          pos: 'adj.',
          m: '出乎意料的',
          sp: [{ t: 'unexpected', n: 1 }],
          ex: '',
          sc: '日常叙述',
          snd: '重音在 pec',
          spk: 'Something unexpected just came up.',
          spkZh: '',
        },
      ],
      clz: null,
    };

    // Default: item 0 has spkZh -> Card 2 enabled; item 1 has empty spkZh -> Card 2 disabled
    const res = compileSpeakChunkEnNotes(sentence, payload, CTX, {
      'take ... for granted': '/teɪk/',
    });
    expect(res.errors).toEqual([]);
    expect(res.clozeNote).toBeNull();
    expect(res.vocabNotes).toHaveLength(2);

    const n0 = res.vocabNotes[0]!;
    expect(n0.modelName).toBe(NOTE_TYPES.SPEAK_CHUNK);
    expect(n0.contextSentenceForTts).toBe(sentence);
    expect(n0.sentencePlainForTts).toBe("Don't take your health for granted.");
    expect(n0.fields.EnableContextCard).toBe('1');
    expect(n0.fields.SoundTip).toBe('/teɪk/ · for 弱读 /fər/，granted 重音在首音节');
    expect(n0.fields.ContextMarked).toContain('<mark class="wa-hl">take</mark>');
    expect(n0.fields.ContextMarked).toContain('<mark class="wa-hl">for granted</mark>');
    expect(n0.fields.SpokenMarked).toContain('<mark class="wa-hl">take</mark>');
    expect(n0.fields.SpokenMarked).toContain('<mark class="wa-hl">for granted</mark>');
    expect(n0.fields.SpeakPrompt).toBe('提醒朋友别把健康当成理所当然');
    expect(n0.fields.SpeakCueHint).toBe("Don't t___ your health for g_____.");
    // XSS safety: raw HTML tags in alt/ex/gr are escaped or stripped
    expect(n0.fields.AltAndNuance).not.toContain('<script>');
    expect(n0.fields.AltAndNuance).toContain('&lt;script&gt;');
    expect(n0.fields.AltAndNuance).not.toContain('<what>');
    expect(n0.fields.AltAndNuance).not.toContain('<b>');

    const n1 = res.vocabNotes[1]!;
    expect(n1.fields.EnableContextCard).toBe('1');
    expect(n1.fields.SpeakPrompt).toBe('');
    expect(n1.fields.SpeakCueHint).toBe('');
    expect(n1.fields.SpokenPlain).toBe('Something unexpected just came up.');

    // Force-enabling Card 2 on item 1 (without spkZh) aligns SpokenPlain/SpeakCueHint with contextPlain (payload.tr)
    const toggled = compileSpeakChunkEnNotes(sentence, payload, CTX, {}, { 0: false, 1: true });
    expect(toggled.vocabNotes[0]!.fields.SpeakPrompt).toBe('');
    expect(toggled.vocabNotes[0]!.fields.SpeakCueHint).toBe('');
    expect(toggled.vocabNotes[1]!.fields.SpeakPrompt).toBe(payload.tr);
    expect(toggled.vocabNotes[1]!.fields.SpokenPlain).toBe(sentence);
    expect(toggled.vocabNotes[1]!.fields.SpeakCueHint).toContain('u_____ happens.');
  });

  it('compiles ZH-to-EN into primary SceneSpeak card with optional Card 1, non-duplicate phrase cards, and empty-input guard', () => {
    const zh = '这件事我心里一直没底。';
    const payload: ZhToEnLlmPayload = {
      en: "I'm still on the fence about how this will pan out.",
      alt: "I'm not quite sure how this will play out.",
      reg: 'casual',
      nu: '母语者常用 pan out 表示事情最终结果如何。',
      hl: [
        { t: 'on the fence', n: 1, m: '犹豫不决、拿不定主意' },
        { t: 'pan out', n: 1, m: '（事情）最终结果如何' },
      ],
      sc: '朋友聊天',
      snd: 'pan out 连读',
    };

    const resDefault = compileSpeakChunkZhNotes(zh, payload, CTX, false);
    expect(resDefault.errors).toEqual([]);
    const primary = resDefault.primaryNote!;
    expect(primary.modelName).toBe(NOTE_TYPES.SPEAK_CHUNK);
    expect(primary.fields.EnableContextCard).toBe('');
    expect(primary.fields.SpeakPrompt).toBe(zh);
    expect(primary.fields.SceneTag).toBe('朋友聊天 · 口语 casual');
    expect(primary.fields.SoundTip).toBe('pan out 连读');
    expect(primary.fields.SpeakCueHint).toContain('on the f____');
    expect(primary.fields.SpeakCueHint).toContain('p__ o__');
    expect(primary.fields.SpokenMarked).toContain('<mark class="wa-hl">on the fence</mark>');
    expect(primary.fields.SpokenMarked).toContain('<mark class="wa-hl">pan out</mark>');

    // Phrase notes only generate Card 1 (EnableContextCard='1', SpeakPrompt='') so Card 2 isn't duplicated
    expect(resDefault.phraseNotes).toHaveLength(2);
    expect(resDefault.phraseNotes[0]!.fields.EnableContextCard).toBe('1');
    expect(resDefault.phraseNotes[0]!.fields.SpeakPrompt).toBe('');
    expect(resDefault.phraseNotes[0]!.fields.ChunkDisplay).toBe('on the fence');

    // Enabling optional Card 1 on primary sets EnableContextCard='1'
    const resWithCtx = compileSpeakChunkZhNotes(zh, payload, CTX, true);
    expect(resWithCtx.primaryNote!.fields.EnableContextCard).toBe('1');

    // Empty/stripped Chinese input never produces a 0-card note (falls back EnableContextCard='1')
    const strippedZh = compileSpeakChunkZhNotes('<>', payload, CTX, false);
    expect(strippedZh.primaryNote!.fields.SpeakPrompt).toBe('');
    expect(strippedZh.primaryNote!.fields.EnableContextCard).toBe('1');
  });
});
