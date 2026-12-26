import { NOTE_TYPE_FIELDS, NOTE_TYPES } from './contracts';
import type { AnkiTemplateSpec } from './templates';

const SPEAK_CHUNK_CSS = `
:root, .card {
  --bg: #ffffff;
  --surface: #f6f8fa;
  --fg: #18181b;
  --muted: #64748b;
  --border: #e2e8f0;
  --accent: #2563eb;
  --accent-soft: #eff6ff;
  --speak: #0f766e;
  --speak-soft: #f0fdfa;
  --hl-bg: #fef08a;
  --hl-fg: #18181b;
}
.nightMode, .night_mode, .nightMode .card, .night_mode .card, .card.nightMode, .card.night_mode {
  --bg: #16161a;
  --surface: #1f2027;
  --fg: #ececef;
  --muted: #9ca3af;
  --border: #2e303a;
  --accent: #60a5fa;
  --accent-soft: #172540;
  --speak: #2dd4bf;
  --speak-soft: #102a29;
  --hl-bg: #5c4813;
  --hl-fg: #fde68a;
}
.card {
  margin: 0;
  padding: 18px 16px 28px;
  background: var(--bg);
  color: var(--fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans CJK SC", sans-serif;
  font-size: 17px;
  line-height: 1.65;
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
.mobile .card { padding: 14px 14px 32px; }
.wa-wrap { max-width: 600px; margin: 0 auto; }
.wa-top { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
.wa-pill {
  display: inline-block;
  font-size: 12px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--surface);
  color: var(--muted);
  border: 1px solid var(--border);
}
.wa-pill-listen { background: var(--accent-soft); color: var(--accent); border-color: transparent; }
.wa-pill-speak { background: var(--speak-soft); color: var(--speak); border-color: transparent; }
.wa-sent { font-size: 21px; line-height: 1.6; font-weight: 500; margin: 10px 0 12px; }
.wa-sent-hero { font-size: 22px; font-weight: 600; margin: 10px 0 8px; }
.wa-sent-dim { font-size: 16px; color: var(--muted); margin: 0 0 6px; }
.wa-prompt { font-size: 23px; font-weight: 700; line-height: 1.5; margin: 12px 0 14px; }
.wa-prompt-dim { font-size: 15px; color: var(--muted); margin: 0 0 8px; }
.wa-hl {
  background: var(--hl-bg);
  color: var(--hl-fg);
  padding: 1px 5px;
  border-radius: 5px;
  font-weight: 700;
}
.wa-action-cue { font-size: 13px; color: var(--muted); margin: 6px 0 14px; }
.wa-cue-back { color: var(--speak); font-weight: 600; }
.wa-audio { margin: 8px 0 10px; }
.wa-audio .replay-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
}
.wa-audio .replay-button svg { width: 32px; height: 32px; }
.wa-hint-wrap { margin-top: 12px; }
.wa-hint-wrap a.hint {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px dashed var(--border);
  background: var(--surface);
  color: var(--muted);
  font-size: 14px;
  text-decoration: none;
}
.wa-hint-wrap div[id^="hint"] {
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface);
  border: 1px solid var(--border);
  font-size: 16px;
  color: var(--fg);
  letter-spacing: 0.01em;
}
.wa-hr { border: 0; border-top: 1px solid var(--border); margin: 16px 0; }
.wa-chunk-head { margin-bottom: 6px; }
.wa-chunk { font-size: 22px; font-weight: 700; color: var(--accent); }
.wa-chunk-inline { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; margin: 12px 0 4px; }
.wa-chunk-tag { font-size: 16px; font-weight: 700; color: var(--speak); }
.wa-sound { font-size: 13.5px; color: var(--muted); }
.wa-meaning { font-size: 18px; font-weight: 600; margin: 4px 0 12px; }
.wa-trans { font-size: 15px; color: var(--muted); margin: 0 0 10px; }
.wa-echo-box {
  margin: 14px 0;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--surface);
  border: 1px solid var(--border);
}
.wa-echo-label { font-size: 12px; font-weight: 700; color: var(--speak); margin-bottom: 4px; }
.wa-echo-sent { font-size: 18px; font-weight: 600; line-height: 1.55; }
.wa-details {
  margin-top: 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
}
.wa-details > summary {
  cursor: pointer;
  min-height: 44px;
  padding: 8px 12px;
  display: flex;
  align-items: center;
  font-size: 14px;
  font-weight: 600;
  color: var(--muted);
}
.wa-details-body { padding: 0 12px 12px; font-size: 15px; line-height: 1.65; }
.wa-meta { margin-top: 14px; font-size: 12px; color: var(--muted); word-break: break-all; }
`.trim();

const AUDIO_CONTEXT_BLOCK =
  '<div class="wa-audio">{{#AudioContext}}{{AudioContext}}{{/AudioContext}}{{^AudioContext}}{{tts en_US voices=Apple_Samantha,Microsoft_Zira:ContextMarked}}{{/AudioContext}}</div>';

const AUDIO_SPOKEN_BLOCK =
  '<div class="wa-audio">{{#AudioSpoken}}{{AudioSpoken}}{{/AudioSpoken}}{{^AudioSpoken}}{{tts en_US voices=Apple_Samantha,Microsoft_Zira:SpokenPlain}}{{/AudioSpoken}}</div>';

export const SPEAK_CHUNK_TEMPLATE: AnkiTemplateSpec = {
  modelName: NOTE_TYPES.SPEAK_CHUNK,
  isCloze: false,
  fields: NOTE_TYPE_FIELDS[NOTE_TYPES.SPEAK_CHUNK],
  css: SPEAK_CHUNK_CSS,
  cardTemplates: [
    {
      Name: 'ContextShadow',
      Front: [
        '{{#EnableContextCard}}',
        '<div class="wa-wrap wa-c1">',
        '  <div class="wa-top"><span class="wa-pill wa-pill-listen">听句认词 · 跟读</span>{{#SceneTag}}<span class="wa-pill">{{SceneTag}}</span>{{/SceneTag}}</div>',
        `  ${AUDIO_CONTEXT_BLOCK}`,
        '  <div class="wa-sent">{{ContextMarked}}</div>',
        '  <div class="wa-action-cue">先听原声，轻声跟读整句，再说出高亮词的意思</div>',
        '  {{#ContextTrans}}<div class="wa-hint-wrap">{{hint:ContextTrans}}</div>{{/ContextTrans}}',
        '</div>',
        '{{/EnableContextCard}}',
      ].join('\n'),
      Back: [
        '<div class="wa-wrap wa-c1">',
        '  <div class="wa-top"><span class="wa-pill wa-pill-listen">听句认词 · 跟读</span>{{#SceneTag}}<span class="wa-pill">{{SceneTag}}</span>{{/SceneTag}}</div>',
        '  <div class="wa-sent wa-sent-dim">{{ContextMarked}}</div>',
        `  {{^SpokenMarked}}${AUDIO_CONTEXT_BLOCK}{{/SpokenMarked}}`,
        '  {{#ContextTrans}}<div class="wa-trans">{{ContextTrans}}</div>{{/ContextTrans}}',
        '  <hr id="answer" class="wa-hr">',
        '  <div class="wa-chunk-head"><div class="wa-chunk">{{ChunkDisplay}}</div>{{#SoundTip}}<div class="wa-sound">{{SoundTip}}</div>{{/SoundTip}}</div>',
        '  <div class="wa-meaning">{{MeaningSimple}}</div>',
        '  {{#SpokenMarked}}<div class="wa-echo-box"><div class="wa-echo-label">口语直接这样说（跟读 1 遍）</div><div class="wa-echo-sent">{{SpokenMarked}}</div>',
        `    ${AUDIO_SPOKEN_BLOCK}`,
        '  </div>{{/SpokenMarked}}',
        '  {{#AltAndNuance}}<details class="wa-details"><summary>替换说法与语感提示</summary><div class="wa-details-body">{{AltAndNuance}}</div></details>{{/AltAndNuance}}',
        '  {{#SourceMeta}}<div class="wa-meta">{{SourceMeta}}</div>{{/SourceMeta}}',
        '</div>',
      ].join('\n'),
    },
    {
      Name: 'SceneSpeak',
      Front: [
        '{{#SpeakPrompt}}',
        '<div class="wa-wrap wa-c2">',
        '  <div class="wa-top"><span class="wa-pill wa-pill-speak">场景开口 · 说英文</span>{{#SceneTag}}<span class="wa-pill">{{SceneTag}}</span>{{/SceneTag}}</div>',
        '  <div class="wa-prompt">{{SpeakPrompt}}</div>',
        '  <div class="wa-action-cue">张嘴说出地道英文（别在心里默念）</div>',
        '  {{#SpeakCueHint}}<div class="wa-hint-wrap">{{hint:SpeakCueHint}}</div>{{/SpeakCueHint}}',
        '</div>',
        '{{/SpeakPrompt}}',
      ].join('\n'),
      Back: [
        '<div class="wa-wrap wa-c2">',
        '  <div class="wa-top"><span class="wa-pill wa-pill-speak">场景开口 · 说英文</span>{{#SceneTag}}<span class="wa-pill">{{SceneTag}}</span>{{/SceneTag}}</div>',
        '  <div class="wa-prompt-dim">{{SpeakPrompt}}</div>',
        '  <hr id="answer" class="wa-hr">',
        `  ${AUDIO_SPOKEN_BLOCK}`,
        '  <div class="wa-sent wa-sent-hero">{{SpokenMarked}}</div>',
        '  <div class="wa-action-cue wa-cue-back">听完立刻大声跟读 1 遍 · 顺口才按 Good</div>',
        '  <div class="wa-chunk-inline"><span class="wa-chunk-tag">{{ChunkDisplay}}</span>{{#SoundTip}}<span class="wa-sound">{{SoundTip}}</span>{{/SoundTip}}</div>',
        '  {{#MeaningSimple}}<div class="wa-trans">{{MeaningSimple}}</div>{{/MeaningSimple}}',
        '  {{#AltAndNuance}}<details class="wa-details"><summary>替换说法与语感提示</summary><div class="wa-details-body">{{AltAndNuance}}</div></details>{{/AltAndNuance}}',
        '  {{#SourceMeta}}<div class="wa-meta">{{SourceMeta}}</div>{{/SourceMeta}}',
        '</div>',
      ].join('\n'),
    },
  ],
};
