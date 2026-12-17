import { useState } from 'preact/hooks';
import type { CompiledVocabEntry } from '../../core/compiler';
import type {
  AnkiDupStatus,
  CompiledNote,
  EnStudyLlmPayload,
  FollowupTurn,
} from '../../shared/contracts';
import { FollowupBox } from './FollowupBox';
import { CLOZE_CHECK_KEY, vocabCheckKey } from './session-bridge';

interface StudyPanelProps {
  sentence: string;
  payload: EnStudyLlmPayload;
  vocabEntries: CompiledVocabEntry[];
  clozeNote: CompiledNote | null;
  checkedIds: Record<string, boolean>;
  dupStatuses: Record<string, AnkiDupStatus>;
  followups: FollowupTurn[];
  followupBusy: boolean;
  onToggleNote: (checkKey: string) => void;
  onUpdateMeaning: (itemIndex: number, meaning: string) => void;
  onAskFollowup: (question: string) => void;
}

export function StudyPanel(props: StudyPanelProps) {
  const [quoteExpanded, setQuoteExpanded] = useState(false);
  const isLongQuote = props.sentence.length > 95;
  const selectedCount =
    props.vocabEntries.filter((e) => props.checkedIds[vocabCheckKey(e.itemIndex)]).length +
    (props.clozeNote && props.checkedIds[CLOZE_CHECK_KEY] ? 1 : 0);

  return (
    <>
      <div class="card">
        <div class="quote-block">
          <div class="between" style="margin-bottom:2px;">
            <span class="muted">原句</span>
            <div class="row">
              {isLongQuote && (
                <button type="button" class="link-btn" onClick={() => setQuoteExpanded((v) => !v)}>
                  {quoteExpanded ? '收起' : '展开'}
                </button>
              )}
              <button
                type="button"
                class="link-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(props.sentence).catch(() => {});
                }}
              >
                复制
              </button>
            </div>
          </div>
          <div class={`quote-text ${isLongQuote && !quoteExpanded ? 'clamped' : ''}`}>
            {props.sentence}
          </div>
        </div>
        <div style="margin-bottom:5px;">{props.payload.tr}</div>
        <div class="muted">句法骨架：{props.payload.gr}</div>
      </div>

      {selectedCount > 3 && (
        <div class="banner warn">
          当前已勾选 {selectedCount} 张卡片（超过 i+1 建议），可精选最核心的 1–3 项以防复习过载。
        </div>
      )}

      <div class="card">
        <div class="between" style="margin-bottom:8px;">
          <strong>候选生词与搭配（每项 1 张原子卡）</strong>
          <span class="muted">已选 {selectedCount}</span>
        </div>
        {props.vocabEntries.map(({ note, itemIndex }) => {
          const item = props.payload.items[itemIndex];
          const dup = props.dupStatuses[note.label.toLowerCase()];
          const checkKey = vocabCheckKey(itemIndex);
          const isChecked = Boolean(props.checkedIds[checkKey]);
          return (
            <div class="item-row" key={checkKey}>
              <div class="between">
                <label class="row" style="cursor:pointer;">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => props.onToggleNote(checkKey)}
                  />
                  <strong>{note.label}</strong>
                  {note.fields.IPA_POS && <span class="muted">{note.fields.IPA_POS}</span>}
                </label>
                <div class="row">
                  {dup?.sameSentenceExists && <span class="pill warn">同句已入库</span>}
                  {!dup?.sameSentenceExists && dup?.otherSentenceExists && (
                    <span class="pill ok">他句已在库（熟词僻义可勾）</span>
                  )}
                </div>
              </div>
              <input
                type="text"
                aria-label={`释义 ${note.label}`}
                value={item?.m ?? note.fields.MeaningContext}
                onInput={(e) =>
                  props.onUpdateMeaning(itemIndex, (e.target as HTMLInputElement).value)
                }
              />
              {item?.ex && <div class="muted">提示：{item.ex}</div>}
            </div>
          );
        })}

        {props.clozeNote && (
          <div class="item-row" style="margin-top:8px;">
            <label class="row" style="cursor:pointer;">
              <input
                type="checkbox"
                checked={Boolean(props.checkedIds[CLOZE_CHECK_KEY])}
                onChange={() => props.onToggleNote(CLOZE_CHECK_KEY)}
              />
              <strong>{props.clozeNote.label}</strong>
              <span class="pill">语法 Cloze 卡</span>
            </label>
            <div class="muted">{props.clozeNote.fields.RuleSummary}</div>
          </div>
        )}
      </div>

      <FollowupBox
        hint="按需追问（最多保留 3 轮，不追问不额外消耗 Token）"
        placeholder="例如：这里为什么用倒装？"
        followups={props.followups}
        busy={props.followupBusy}
        onAsk={props.onAskFollowup}
      />
    </>
  );
}
