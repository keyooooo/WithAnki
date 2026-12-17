import { useState } from 'preact/hooks';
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

export function ZhToEnPanel(props: ZhToEnPanelProps) {
  const [quoteExpanded, setQuoteExpanded] = useState(false);
  const isLongQuote = props.chineseSentence.length > 48;

  return (
    <>
      <div class="card">
        <div class="quote-block">
          <div class="between" style="margin-bottom:2px;">
            <span class="muted">原中文表达</span>
            <div class="row">
              <span class="pill">{props.payload.reg}</span>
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
            <label for="wa-zh-en-edit">地道英文表达（可直接微调，导入时生成英文发音）</label>
            {props.payload.alt && (
              <button type="button" class="btn sm" onClick={props.onSwapWithAlt}>
                切换替换表达
              </button>
            )}
          </div>
          <textarea
            id="wa-zh-en-edit"
            value={props.payload.en}
            onInput={(e) => props.onUpdateEnglish((e.target as HTMLTextAreaElement).value)}
          />
        </div>

        {props.payload.alt && (
          <div class="muted" style="margin-bottom:6px;">
            替换说法：{props.payload.alt}
          </div>
        )}
        <div style="font-size:13px;">母语表达解析：{props.payload.nu}</div>
      </div>

      <div class="card">
        <strong style="display:block;margin-bottom:8px;">将写入 Anki 的卡片</strong>

        {props.primaryNote && (
          <div class="item-row">
            <label class="row" style="cursor:pointer;">
              <input
                type="checkbox"
                checked={Boolean(props.checkedIds[ZH_PRIMARY_CHECK_KEY])}
                onChange={() => props.onToggleNote(ZH_PRIMARY_CHECK_KEY)}
              />
              <strong>中译地道英文主卡</strong>
              <span class="pill ok">正面中文 → 背面地道英文 + 语音</span>
            </label>
          </div>
        )}

        {props.phraseEntries.length > 0 && (
          <div style="margin-top:10px;">
            <div class="muted" style="margin-bottom:6px;">
              可选：同时将句中地道短语拆出为独立生词卡（共享同一整句语音）
            </div>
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
                  </label>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <FollowupBox
        hint="按需追问（例如：更正式/更口语怎么说？最多保留 3 轮）"
        placeholder="例如：发邮件给客户用哪句更合适？"
        followups={props.followups}
        busy={props.followupBusy}
        onAsk={props.onAskFollowup}
      />
    </>
  );
}
