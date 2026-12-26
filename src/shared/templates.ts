import { NOTE_TYPE_FIELDS, NOTE_TYPES, type NoteTypeName } from './contracts';
import { SPEAK_CHUNK_TEMPLATE } from './speak-template';

export interface AnkiTemplateSpec {
  readonly modelName: NoteTypeName;
  readonly isCloze: boolean;
  readonly fields: readonly string[];
  readonly css: string;
  readonly cardTemplates: readonly {
    readonly Name: string;
    readonly Front: string;
    readonly Back: string;
  }[];
}

const SHARED_CSS = `
:root, .card {
  --wa-bg: #ffffff;
  --wa-fg: #1f2328;
  --wa-muted: #59636e;
  --wa-border: #d0d7de;
  --wa-panel: #f6f8fa;
  --wa-hl-bg: #fff3b0;
  --wa-hl-fg: #1f2328;
  --wa-accent: #1d4ed8;
}
.nightMode, .night_mode, .nightMode .card, .night_mode .card, .card.nightMode, .card.night_mode {
  --wa-bg: #1e1e1e;
  --wa-fg: #e6edf3;
  --wa-muted: #9da7b3;
  --wa-border: #363b42;
  --wa-panel: #262a30;
  --wa-hl-bg: #5c4813;
  --wa-hl-fg: #ffe082;
  --wa-accent: #7aa2ff;
}
.card {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans CJK SC", sans-serif;
  font-size: 18px;
  line-height: 1.6;
  color: var(--wa-fg);
  background: var(--wa-bg);
  text-align: left;
  padding: 16px;
}
.wa-sent { font-size: 20px; line-height: 1.65; margin: 0 0 12px; }
.wa-hl {
  background: var(--wa-hl-bg);
  color: var(--wa-hl-fg);
  padding: 1px 4px;
  border-radius: 4px;
  font-weight: 600;
}
.wa-badge {
  display: inline-block;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--wa-panel);
  color: var(--wa-muted);
  border: 1px solid var(--wa-border);
  margin-bottom: 10px;
}
.wa-hr { border: 0; border-top: 1px solid var(--wa-border); margin: 14px 0; }
.wa-target { font-size: 21px; font-weight: 700; color: var(--wa-accent); margin: 0 0 4px; }
.wa-ipa { font-size: 14px; color: var(--wa-muted); margin: 0 0 8px; }
.wa-meaning { font-size: 18px; font-weight: 500; margin: 0 0 10px; }
.wa-trans { font-size: 15px; color: var(--wa-muted); margin: 0 0 10px; }
.wa-audio { margin: 8px 0 12px; }
.wa-details {
  margin-top: 10px;
  border: 1px solid var(--wa-border);
  border-radius: 8px;
  background: var(--wa-panel);
}
.wa-details > summary {
  cursor: pointer;
  padding: 10px 12px;
  min-height: 44px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  font-size: 14px;
  font-weight: 600;
  color: var(--wa-muted);
}
.wa-details-body {
  padding: 0 12px 12px;
  font-size: 15px;
  line-height: 1.6;
}
.wa-meta {
  margin-top: 12px;
  font-size: 12px;
  color: var(--wa-muted);
  word-break: break-all;
}
.cloze { font-weight: 700; color: var(--wa-accent); }
`.trim();

const AUDIO_BLOCK = `<div class="wa-audio">{{#AudioSentence}}{{AudioSentence}}{{/AudioSentence}}{{^AudioSentence}}{{tts en_US voices=Apple_Samantha,Microsoft_Zira:SentencePlain}}{{/AudioSentence}}</div>`;

export const ANKI_TEMPLATES: Record<NoteTypeName, AnkiTemplateSpec> = {
  [NOTE_TYPES.SPEAK_CHUNK]: SPEAK_CHUNK_TEMPLATE,
  [NOTE_TYPES.TSC]: {
    modelName: NOTE_TYPES.TSC,
    isCloze: false,
    fields: NOTE_TYPE_FIELDS[NOTE_TYPES.TSC],
    css: SHARED_CSS,
    cardTemplates: [
      {
        Name: 'Recognition',
        Front: `<div class="wa-sent">{{SentenceMarked}}</div>`,
        Back: [
          `<div class="wa-sent">{{SentenceMarked}}</div>`,
          AUDIO_BLOCK,
          `<hr id="answer" class="wa-hr">`,
          `<div class="wa-target">{{TargetDisplay}}</div>`,
          `{{#IPA_POS}}<div class="wa-ipa">{{IPA_POS}}</div>{{/IPA_POS}}`,
          `<div class="wa-meaning">{{MeaningContext}}</div>`,
          `{{#SentenceTrans}}<div class="wa-trans">{{SentenceTrans}}</div>{{/SentenceTrans}}`,
          `{{#GrammarNotes}}<details class="wa-details"><summary>句法与用法解析</summary><div class="wa-details-body">{{GrammarNotes}}</div></details>{{/GrammarNotes}}`,
          `{{#SourceMeta}}<div class="wa-meta">{{SourceMeta}}</div>{{/SourceMeta}}`,
        ].join('\n'),
      },
    ],
  },
  [NOTE_TYPES.GRAMMAR_CLOZE]: {
    modelName: NOTE_TYPES.GRAMMAR_CLOZE,
    isCloze: true,
    fields: NOTE_TYPE_FIELDS[NOTE_TYPES.GRAMMAR_CLOZE],
    css: SHARED_CSS,
    cardTemplates: [
      {
        Name: 'Cloze',
        Front: `<div class="wa-sent">{{cloze:ClozeText}}</div>`,
        Back: [
          `<div class="wa-sent">{{cloze:ClozeText}}</div>`,
          AUDIO_BLOCK,
          `<hr id="answer" class="wa-hr">`,
          `<div class="wa-meaning">{{RuleSummary}}</div>`,
          `{{#GrammarDetails}}<details class="wa-details"><summary>句法详情与译文</summary><div class="wa-details-body">{{GrammarDetails}}</div></details>{{/GrammarDetails}}`,
          `{{#SourceMeta}}<div class="wa-meta">{{SourceMeta}}</div>{{/SourceMeta}}`,
        ].join('\n'),
      },
    ],
  },
  [NOTE_TYPES.ZH_TO_EN]: {
    modelName: NOTE_TYPES.ZH_TO_EN,
    isCloze: false,
    fields: NOTE_TYPE_FIELDS[NOTE_TYPES.ZH_TO_EN],
    css: SHARED_CSS,
    cardTemplates: [
      {
        Name: 'ZhToNativeEn',
        Front: [
          `{{#RegisterHint}}<div class="wa-badge">{{RegisterHint}}</div>{{/RegisterHint}}`,
          `<div class="wa-sent">{{ChinesePrompt}}</div>`,
        ].join('\n'),
        Back: [
          `{{#RegisterHint}}<div class="wa-badge">{{RegisterHint}}</div>{{/RegisterHint}}`,
          `<div class="wa-trans">{{ChinesePrompt}}</div>`,
          `<hr id="answer" class="wa-hr">`,
          `<div class="wa-sent">{{EnglishMarked}}</div>`,
          AUDIO_BLOCK,
          `{{#NuanceNotes}}<details class="wa-details"><summary>地道表达解析与替换说法</summary><div class="wa-details-body">{{NuanceNotes}}</div></details>{{/NuanceNotes}}`,
          `{{#SourceMeta}}<div class="wa-meta">{{SourceMeta}}</div>{{/SourceMeta}}`,
        ].join('\n'),
      },
    ],
  },
};
