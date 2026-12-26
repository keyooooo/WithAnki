import { useEffect, useState } from 'preact/hooks';
import { type CompiledNote, NOTE_TYPES } from '../../shared/contracts';

interface CardPreviewProps {
  notes: CompiledNote[];
  hasAzureTts: boolean;
  defaultOpen?: boolean;
}

const CLOZE_RE = /\{\{c1::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;

export function renderClozePreviewHtml(clozeText: string, side: 'front' | 'back'): string {
  return clozeText.replace(CLOZE_RE, (_m, ans: string, hint?: string) => {
    if (side === 'front') {
      const label = hint?.trim() ? hint.trim() : '...';
      return `<span class="wa-hl">[${label}]</span>`;
    }
    return `<span class="wa-hl">${ans}</span>`;
  });
}

export function CardPreview({ notes, hasAzureTts, defaultOpen = true }: CardPreviewProps) {
  const [side, setSide] = useState<'front' | 'back'>('back');
  const [speakTrack, setSpeakTrack] = useState<'c1' | 'c2'>('c2');
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    if (notes.length > 0 && idx >= notes.length) {
      setIdx(notes.length - 1);
    }
  }, [idx, notes.length]);

  if (notes.length === 0) return null;
  const safeIdx = Math.min(idx, notes.length - 1);
  const note = notes[safeIdx]!;
  const audioLabel = hasAzureTts ? '语音：Azure Neural MP3' : '语音：Anki 原生 {{tts en_US}}';

  const isSpeak = note.modelName === NOTE_TYPES.SPEAK_CHUNK;
  const hasC1 = Boolean(note.fields.EnableContextCard);
  const hasC2 = Boolean(note.fields.SpeakPrompt);
  const activeTrack: 'c1' | 'c2' = hasC1 && hasC2 ? speakTrack : hasC2 ? 'c2' : 'c1';

  return (
    <details class="card disclosure" open={defaultOpen}>
      <summary>
        <span>
          卡片预览（{safeIdx + 1}/{notes.length} · {note.modelName}）
        </span>
      </summary>

      <div class="disclosure-body">
        <div class="row" style="margin-top:8px;">
          <button
            type="button"
            class={`btn sm ${side === 'front' ? 'primary' : ''}`}
            onClick={() => setSide('front')}
          >
            正面
          </button>
          <button
            type="button"
            class={`btn sm ${side === 'back' ? 'primary' : ''}`}
            onClick={() => setSide('back')}
          >
            背面
          </button>
          {isSpeak && hasC1 && hasC2 && (
            <>
              <button
                type="button"
                class={`chip-toggle ${activeTrack === 'c1' ? 'on' : ''}`}
                aria-pressed={activeTrack === 'c1'}
                onClick={() => setSpeakTrack('c1')}
              >
                Card 1 听句跟读
              </button>
              <button
                type="button"
                class={`chip-toggle ${activeTrack === 'c2' ? 'on' : ''}`}
                aria-pressed={activeTrack === 'c2'}
                onClick={() => setSpeakTrack('c2')}
              >
                Card 2 场景开口
              </button>
            </>
          )}
          {notes.length > 1 && (
            <button
              type="button"
              class="btn sm"
              onClick={() => setIdx((safeIdx + 1) % notes.length)}
            >
              下一张
            </button>
          )}
        </div>

        <div class="preview-box">
          {isSpeak && activeTrack === 'c1' && (
            <>
              <div class="row" style="margin-bottom:6px;">
                <span class="pill">听句认词 · 跟读</span>
                {note.fields.SceneTag && <span class="pill">{note.fields.SceneTag}</span>}
              </div>
              {side === 'front' && (
                <div class="muted" style="margin-bottom:4px;">
                  {audioLabel}
                </div>
              )}
              <div dangerouslySetInnerHTML={{ __html: note.fields.ContextMarked ?? '' }} />
              {side === 'back' && (
                <>
                  {note.fields.ContextTrans && (
                    <div class="muted" style="margin-top:4px;">
                      {note.fields.ContextTrans}
                    </div>
                  )}
                  <hr style="border:0;border-top:1px solid var(--border);margin:8px 0;" />
                  <div style="font-weight:700;color:var(--accent);">{note.fields.ChunkDisplay}</div>
                  {note.fields.SoundTip && <div class="muted">{note.fields.SoundTip}</div>}
                  <div style="margin:4px 0;">{note.fields.MeaningSimple}</div>
                  {note.fields.SpokenMarked && (
                    <div class="echo-row" style="margin-left:0;margin-top:6px;">
                      <div class="muted">口语直接这样说（跟读 1 遍）</div>
                      <div dangerouslySetInnerHTML={{ __html: note.fields.SpokenMarked }} />
                      <div class="muted" style="margin-top:4px;">
                        {audioLabel}
                      </div>
                    </div>
                  )}
                  {note.fields.AltAndNuance && (
                    <details>
                      <summary>替换说法与语感提示</summary>
                      <div dangerouslySetInnerHTML={{ __html: note.fields.AltAndNuance }} />
                    </details>
                  )}
                </>
              )}
            </>
          )}

          {isSpeak && activeTrack === 'c2' && (
            <>
              <div class="row" style="margin-bottom:6px;">
                <span class="pill ok">场景开口 · 说英文</span>
                {note.fields.SceneTag && <span class="pill">{note.fields.SceneTag}</span>}
              </div>
              <div style="font-weight:700;font-size:15px;margin-bottom:6px;">
                {note.fields.SpeakPrompt}
              </div>
              {side === 'front' && note.fields.SpeakCueHint && (
                <details>
                  <summary>开口提示脚手架（卡壳时点开）</summary>
                  <div style="margin-top:4px;">{note.fields.SpeakCueHint}</div>
                </details>
              )}
              {side === 'back' && (
                <>
                  <hr style="border:0;border-top:1px solid var(--border);margin:8px 0;" />
                  <div class="muted" style="margin-bottom:4px;">
                    {audioLabel}
                  </div>
                  <div
                    style="font-size:15px;font-weight:600;"
                    dangerouslySetInnerHTML={{ __html: note.fields.SpokenMarked ?? '' }}
                  />
                  <div class="row" style="margin-top:6px;">
                    <strong style="color:var(--accent);">{note.fields.ChunkDisplay}</strong>
                    {note.fields.SoundTip && <span class="muted">{note.fields.SoundTip}</span>}
                  </div>
                  {note.fields.MeaningSimple && (
                    <div class="muted" style="margin-top:4px;">
                      {note.fields.MeaningSimple}
                    </div>
                  )}
                  {note.fields.AltAndNuance && (
                    <details>
                      <summary>替换说法与语感提示</summary>
                      <div dangerouslySetInnerHTML={{ __html: note.fields.AltAndNuance }} />
                    </details>
                  )}
                </>
              )}
            </>
          )}

          {note.modelName === NOTE_TYPES.TSC && (
            <>
              <div dangerouslySetInnerHTML={{ __html: note.fields.SentenceMarked ?? '' }} />
              {side === 'back' && (
                <>
                  <div class="muted" style="margin:6px 0;">
                    {audioLabel}
                  </div>
                  <hr style="border:0;border-top:1px solid var(--border);margin:8px 0;" />
                  <div style="font-weight:700;color:var(--accent);">
                    {note.fields.TargetDisplay}
                  </div>
                  {note.fields.IPA_POS && <div class="muted">{note.fields.IPA_POS}</div>}
                  <div style="margin:4px 0;">{note.fields.MeaningContext}</div>
                  {note.fields.SentenceTrans && (
                    <div class="muted">{note.fields.SentenceTrans}</div>
                  )}
                  {note.fields.GrammarNotes && (
                    <details>
                      <summary>句法与用法解析</summary>
                      <div dangerouslySetInnerHTML={{ __html: note.fields.GrammarNotes }} />
                    </details>
                  )}
                </>
              )}
            </>
          )}

          {note.modelName === NOTE_TYPES.GRAMMAR_CLOZE && (
            <>
              <div
                dangerouslySetInnerHTML={{
                  __html: renderClozePreviewHtml(note.fields.ClozeText ?? '', side),
                }}
              />
              {side === 'back' && (
                <>
                  <div class="muted" style="margin:6px 0;">
                    {audioLabel}
                  </div>
                  <hr style="border:0;border-top:1px solid var(--border);margin:8px 0;" />
                  <div>{note.fields.RuleSummary}</div>
                  {note.fields.GrammarDetails && (
                    <details>
                      <summary>句法详情与译文</summary>
                      <div dangerouslySetInnerHTML={{ __html: note.fields.GrammarDetails }} />
                    </details>
                  )}
                </>
              )}
            </>
          )}

          {note.modelName === NOTE_TYPES.ZH_TO_EN && (
            <>
              <div class="pill" style="margin-bottom:6px;display:inline-block;">
                {note.fields.RegisterHint}
              </div>
              <div style="font-weight:600;margin-bottom:6px;">{note.fields.ChinesePrompt}</div>
              {side === 'back' && (
                <>
                  <hr style="border:0;border-top:1px solid var(--border);margin:8px 0;" />
                  <div dangerouslySetInnerHTML={{ __html: note.fields.EnglishMarked ?? '' }} />
                  <div class="muted" style="margin:6px 0;">
                    {audioLabel}
                  </div>
                  {note.fields.NuanceNotes && (
                    <details>
                      <summary>地道表达解析与替换说法</summary>
                      <div dangerouslySetInnerHTML={{ __html: note.fields.NuanceNotes }} />
                    </details>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </details>
  );
}
