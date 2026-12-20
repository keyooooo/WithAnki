import { useState } from 'preact/hooks';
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
  const [idx, setIdx] = useState(0);

  if (notes.length === 0) return null;
  const safeIdx = Math.min(idx, notes.length - 1);
  const note = notes[safeIdx]!;
  const audioLabel = hasAzureTts ? '语音：Azure Neural MP3' : '语音：Anki 原生 {{tts en_US}}';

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
