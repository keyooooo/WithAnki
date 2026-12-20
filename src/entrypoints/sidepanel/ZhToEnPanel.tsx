import { useEffect, useState } from 'preact/hooks';
import type { CompiledPhraseEntry } from '../../core/compiler';
import type { CompiledNote, FollowupTurn, ZhToEnLlmPayload } from '../../shared/contracts';
import { FollowupBox } from './FollowupBox';
import { phraseCheckKey, ZH_PRIMARY_CHECK_KEY } from './session-bridge';

interface ZhToEnPanelProps {
  chineseSentence: string;
  payload: ZhToEnLlmPayload;
  primaryNote: CompiledNote | null;
  phraseEntries: CompiledPhraseEntry[];
  checkedIds: Record<string, boolean>;
  followups: FollowupTurn[];
  followupBusy: boolean;
  onToggleNote: (checkKey: string) => void;
  onUpdateEnglish: (nextEn: string) => void;
  onSwapWithAlt: () => void;
  onAskFollowup: (question: string) => void;
}

const REG_LABELS: Record<ZhToEnLlmPayload['reg'], string> = {
  casual: '口语 casual',
  neutral: '中性 neutral',
  formal: '正式 formal',
};

export function ZhToEnPanel(props: ZhToEnPanelProps) {
  const [quoteExpanded, setQuoteExpanded] = useState(false);
  const [copiedEn, setCopiedEn] = useState(false);
  const isLongQuote = props.chineseSentence.length > 48;

  useEffect(() => {
    if (!copiedEn) return;
    const t = window.setTimeout(() => setCopiedEn(false), 1500);
    return () => window.clearTimeout(t);
  }, [copiedEn]);

  return (
    <>
      <div class="card">
        <div class="quote-block">
          <div class="between" style="margin-bottom:3px;">
            <span class="muted">原中文</span>
            <div class="row">
              <span class="pill">{REG_LABELS[props.payload.reg] ?? props.payload.reg}</span>
              {isLongQuote && (
                <button type="button" class="link-btn" onClick={() => setQuoteExpanded((v) => !v)}>
                  {quoteExpanded ? '收起' : '展开'}
                </button>
              )}
            </div>
          </div>
          <div class={`quote-text ${isLongQuote && !quoteExpanded ? 'clamped' : ''}`}>
            {props.chineseSentence}
          </div>
        </div>

        <div class="field-group" style="margin-bottom:8px;">
          <div class="between">
            <label for="wa-zh-en-edit">地道英文表达（可直接微调）</label>
            <div class="row">
              <button
                type="button"
                class="link-btn"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(props.payload.en)
                    .then(() => setCopiedEn(true))
                    .catch(() => {});
                }}
              >
                {copiedEn ? '已复制' : '复制英文'}
              </button>
              {props.payload.alt && (
                <button type="button" class="btn sm" onClick={props.onSwapWithAlt}>
                  切换替换表达
                </button>
              )}
            </div>
          </div>
          <textarea
            id="wa-zh-en-edit"
            value={props.payload.en}
            onInput={(e) => props.onUpdateEnglish((e.target as HTMLTextAreaElement).value)}
          />
        </div>

        {props.payload.alt && (
          <div class="muted" style="margin-bottom:5px;">
            替换说法：{props.payload.alt}
          </div>
        )}
        <div style="font-size:13px;">{props.payload.nu}</div>
      </div>

      <div class="card">
        <strong style="display:block;margin-bottom:6px;">将写入 Anki 的卡片</strong>

        <div class="item-list">
          {props.primaryNote && (
            <div class="item-row">
              <label class="row" style="cursor:pointer;">
                <input
                  type="checkbox"
                  checked={Boolean(props.checkedIds[ZH_PRIMARY_CHECK_KEY])}
                  onChange={() => props.onToggleNote(ZH_PRIMARY_CHECK_KEY)}
                />
                <strong>中译地道英文主卡</strong>
                <span class="pill ok">正面中文 → 背面英文 + 语音</span>
              </label>
            </div>
          )}

          {props.phraseEntries.map(({ note, phraseIndex }) => {
            const checkKey = phraseCheckKey(phraseIndex);
            return (
              <div class="item-row" key={checkKey}>
                <label class="row" style="cursor:pointer;">
                  <input
                    type="checkbox"
                    checked={Boolean(props.checkedIds[checkKey])}
                    onChange={() => props.onToggleNote(checkKey)}
                  />
                  <strong>{note.label}</strong>
                  <span class="muted">{note.fields.MeaningContext}</span>
                  <span class="pill">短语卡</span>
                </label>
              </div>
            );
          })}
        </div>
      </div>

      <FollowupBox
        hint="按需追问（最多保留 3 轮）"
        placeholder="继续追问，如：发邮件给客户用哪句更合适？（最多 3 轮）"
        followups={props.followups}
        busy={props.followupBusy}
        onAsk={props.onAskFollowup}
      />
    </>
  );
}
