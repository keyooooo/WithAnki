import { describe, expect, it } from 'vitest';
import {
  compileClozeText,
  compileEnStudyNotes,
  compileHighlightedHtml,
  compileZhToEnNotes,
} from '../../src/core/compiler';
import { NOTE_TYPES } from '../../src/shared/contracts';

const CTX = {
  sourceTitle: 'Sample <Article>',
  sourceUrl: 'https://example.com/post?a=1&b=2',
};

describe('deterministic span & template compiler', () => {
  it('highlights discontinuous phrasal verbs without mutating original sentence', () => {
    const res = compileHighlightedHtml('We often take our close friends for granted.', [
      { t: 'take', n: 1 },
      { t: 'for granted', n: 1 },
    ]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toBe(
        'We often <mark class="wa-hl">take</mark> our close friends <mark class="wa-hl">for granted</mark>.',
      );
    }
  });

  it('respects word boundaries first so "in" does not corrupt "information"', () => {
    const res = compileHighlightedHtml('The information in this report is vital.', [
      { t: 'in', n: 1 },
    ]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toBe('The information <mark class="wa-hl">in</mark> this report is vital.');
    }
  });

  it('supports n=2 occurrence and safely highlights words named "mark" or "class"', () => {
    const res = compileHighlightedHtml('Leave a mark on the class and mark the class again.', [
      { t: 'mark', n: 2 },
      { t: 'class', n: 1 },
    ]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toBe(
        'Leave a mark on the <mark class="wa-hl">class</mark> and <mark class="wa-hl">mark</mark> the class again.',
      );
    }
  });

  it('handles curly quotes and multiple spaces cleanly and rejects overlapping spans', () => {
    const ok = compileHighlightedHtml('It\u2019s   hard to tell.', [{ t: "It's", n: 1 }]);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data).toBe('<mark class="wa-hl">It&#39;s</mark> hard to tell.');
    }

    const overlap = compileHighlightedHtml('take it for granted', [
      { t: 'take it', n: 1 },
      { t: 'it for', n: 1 },
    ]);
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) {
      expect(overlap.error.code).toBe('SPAN_MATCH_FAILED');
    }
  });

  it('escapes XSS and sanitizes :: and }} in Cloze hints and text, sharing c1 across 2 spans', () => {
    const res = compileClozeText(
      'Not only did <script>x</script> fail, but also we learned.',
      [
        { t: 'Not only', n: 1 },
        { t: 'but also', n: 1 },
      ],
      '倒装::结构}}',
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).not.toContain('<script>');
      expect(res.data).toContain('&lt;script&gt;');
      expect(res.data).toContain('{{c1::Not only::倒装&#58;&#58;结构&#125;&#125;}}');
      expect(res.data).toContain('{{c1::but also::倒装&#58;&#58;结构&#125;&#125;}}');
      expect(res.data).not.toContain('{{c2::');
    }

    // Surrounding literal {{c2::...}} and boundary } / : must never collide with Anki Cloze parser
    const edge = compileClozeText(
      'In Anki, {{c2::cloze}} hides {x} when Off the Clock: starts.',
      [{ t: 'Off the Clock:', n: 1 }],
      '习语',
    );
    expect(edge.ok).toBe(true);
    if (edge.ok) {
      expect(edge.data).not.toContain('{{c2::');
      expect(edge.data).toContain('&#123;&#123;c2&#58;&#58;cloze&#125;&#125;');
      expect(edge.data).toContain('{{c1::Off the Clock&#58;::习语}}');
      expect(edge.data).not.toContain(':::');
    }
  });

  it('compiles en_study into atomic TSC notes + optional Cloze note sharing one group tag', () => {
    const out = compileEnStudyNotes(
      'Not until he arrived did we take the warning seriously.',
      {
        tr: '直到他到来，我们才认真对待这个警告。',
        gr: 'Not until 置于句首引起主句部分倒装。',
        items: [
          {
            k: 'take ... seriously',
            pos: 'phr.',
            m: '认真对待',
            sp: [
              { t: 'take', n: 1 },
              { t: 'seriously', n: 1 },
            ],
            ex: '常用于否定或提醒语境',
          },
        ],
        clz: {
          sp: [{ t: 'did we', n: 1 }],
          h: '部分倒装',
          r: 'Not until 放句首，主句助动词提前。',
        },
      },
      CTX,
      { 'take ... seriously': '/teɪk/' },
    );

    expect(out.errors).toEqual([]);
    expect(out.vocabNotes).toHaveLength(1);
    expect(out.clozeNote).not.toBeNull();
    expect(out.vocabNotes[0]!.modelName).toBe(NOTE_TYPES.TSC);
    expect(out.vocabNotes[0]!.fields.IPA_POS).toBe('/teɪk/ · phr.');
    expect(out.vocabNotes[0]!.fields.SourceMeta).not.toContain('<');
    expect(out.clozeNote!.modelName).toBe(NOTE_TYPES.GRAMMAR_CLOZE);
    expect(out.vocabNotes[0]!.tags[2]).toBe(out.clozeNote!.tags[2]);
  });

  it('compiles zh_to_en into WithAnki_ZhToEn_v1 primary card + optional TSC phrase cards', () => {
    const out = compileZhToEnNotes(
      '这件事我心里一直没底。',
      {
        en: "I'm still on the fence about how this will pan out.",
        alt: "I'm not quite sure how this is going to play out.",
        reg: 'casual',
        nu: '英语母语者常用 pan out 表示事情最终进展如何。',
        hl: [
          { t: 'on the fence', n: 1, m: '犹豫不决、没拿定主意' },
          { t: 'pan out', n: 1, m: '（事情）最终结果如何' },
        ],
      },
      CTX,
    );

    expect(out.errors).toEqual([]);
    expect(out.primaryNote).not.toBeNull();
    expect(out.primaryNote!.modelName).toBe(NOTE_TYPES.ZH_TO_EN);
    expect(out.primaryNote!.fields.ChinesePrompt).toBe('这件事我心里一直没底。');
    expect(out.primaryNote!.fields.EnglishMarked).toContain(
      '<mark class="wa-hl">on the fence</mark>',
    );
    expect(out.primaryNote!.fields.EnglishMarked).toContain('<mark class="wa-hl">pan out</mark>');
    expect(out.primaryNote!.fields.NuanceNotes).toContain('替换表达');
    expect(out.phraseNotes).toHaveLength(2);
    expect(out.phraseNotes[0]!.modelName).toBe(NOTE_TYPES.TSC);
    expect(out.phraseNotes[0]!.sentencePlainForTts).toBe(out.primaryNote!.sentencePlainForTts);
  });

  it('sanitizes external dictionary IPA and preserves original itemIndex on partial span failure', () => {
    const out = compileEnStudyNotes(
      'Her resilience impressed everyone.',
      {
        tr: '她的韧性打动了所有人。',
        gr: '简单主谓宾结构。',
        items: [
          { k: 'nonexistent', pos: 'n.', m: '不存在的词', sp: [{ t: 'ghost', n: 1 }], ex: '' },
          {
            k: 'resilience',
            pos: 'n.',
            m: '韧性',
            sp: [{ t: 'resilience', n: 1 }],
            ex: '常见积极特质',
          },
        ],
        clz: null,
      },
      CTX,
      { resilience: '/rɪˈzɪljəns/<script>alert(1)</script>' },
    );

    expect(out.errors).toHaveLength(1);
    expect(out.vocabEntries).toHaveLength(1);
    expect(out.vocabEntries[0]!.itemIndex).toBe(1);
    expect(out.vocabEntries[0]!.note.fields.IPA_POS).not.toContain('<');
    expect(out.vocabEntries[0]!.note.fields.IPA_POS).not.toContain('>');
  });

  it('matches spans containing < or >, merges overlapping zh_to_en highlights, and disambiguates duplicate lemmas', () => {
    const ltGt = compileEnStudyNotes(
      'Use x < 5 or a -> b in Python.',
      {
        tr: '在 Python 里使用 x < 5 或 a -> b。',
        gr: '比较运算符',
        items: [
          { k: 'x < 5', pos: 'expr.', m: '小于 5', sp: [{ t: 'x < 5', n: 1 }], ex: '' },
          { k: 'mark', pos: 'n.', m: '记号', sp: [{ t: 'Python', n: 1 }], ex: '' },
          { k: 'mark', pos: 'v.', m: '标记', sp: [{ t: 'Use', n: 1 }], ex: '' },
        ],
        clz: null,
      },
      CTX,
    );
    expect(ltGt.errors).toEqual([]);
    expect(ltGt.vocabNotes).toHaveLength(3);
    expect(ltGt.vocabNotes[0]!.fields.SentenceMarked).toContain(
      '<mark class="wa-hl">x &lt; 5</mark>',
    );
    expect(ltGt.vocabNotes[1]!.id).not.toBe(ltGt.vocabNotes[2]!.id);

    const overlapZh = compileZhToEnNotes(
      '别把它当成理所当然。',
      {
        en: "Don't take it for granted.",
        reg: 'casual',
        nu: '常见固定搭配',
        hl: [
          { t: 'take it for granted', n: 1, m: '把它当理所当然' },
          { t: 'for granted', n: 1, m: '理所当然' },
        ],
      },
      CTX,
    );
    expect(overlapZh.errors).toEqual([]);
    expect(overlapZh.primaryNote!.fields.EnglishMarked).toContain(
      '<mark class="wa-hl">take it for granted</mark>',
    );
  });
});
