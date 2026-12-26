// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compileClozeText } from '../../src/core/compiler';
import { extractSentenceAroundSelection } from '../../src/core/sentence';
import { getRangeOffsetsInContainer } from '../../src/entrypoints/content';
import { CardPreview, renderClozePreviewHtml } from '../../src/entrypoints/sidepanel/CardPreview';
import { NOTE_TYPES } from '../../src/shared/contracts';

describe('CardPreview Cloze rendering & content.ts DOM range sentence extraction', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it('renders Cloze preview with apostrophes, single colons, empty hint fallback, and GrammarDetails', () => {
    const compiled = compileClozeText(
      "It didn't start at 10:30.",
      [{ t: "didn't start at 10:30", n: 1 }],
      '',
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const frontHtml = renderClozePreviewHtml(compiled.data, 'front');
    expect(frontHtml).toContain('[...]');
    expect(frontHtml).not.toContain('{{c1::');

    const backHtml = renderClozePreviewHtml(compiled.data, 'back');
    expect(backHtml).toContain('didn&#39;t start at 10&#58;30');

    render(
      <CardPreview
        hasAzureTts={false}
        notes={[
          {
            id: 'c1',
            modelName: NOTE_TYPES.GRAMMAR_CLOZE,
            label: 'Cloze',
            sentencePlainForTts: "It didn't start at 10:30.",
            tags: [],
            fields: {
              ClozeText: compiled.data,
              RuleSummary: '否定一般过去时',
              GrammarDetails: '<p>完整语法细节</p>',
            },
          },
        ]}
      />,
      container,
    );

    expect(container.textContent).toContain("It didn't start at 10:30.");
    expect(container.textContent).toContain('完整语法细节');
  });

  it('extracts the second sentence when a repeated word is selected inside a multi-sentence paragraph', () => {
    const p = document.createElement('p');
    p.innerHTML = 'We <em>take</em> notes daily. They <strong>take</strong> freedom for granted.';
    document.body.appendChild(p);
    try {
      const strongText = p.querySelector('strong')!.firstChild!;
      const range = document.createRange();
      range.setStart(strongText, 0);
      range.setEnd(strongText, 4);
      const offsets = getRangeOffsetsInContainer(p, range);
      expect(offsets).not.toBeNull();
      const sent = extractSentenceAroundSelection(
        p.textContent ?? '',
        offsets!.start,
        offsets!.end,
      );
      expect(sent).toBe('They take freedom for granted.');
    } finally {
      p.remove();
    }
  });
});
