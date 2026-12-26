import { useEffect, useState } from 'preact/hooks';
import type { CompiledVocabEntry } from '../../core/compiler';
import type {
  AnkiDupStatus,
  AppError,
  CardTemplateMode,
  CompiledNote,
  EnStudyLlmPayload,
  FollowupTurn,
} from '../../shared/contracts';
import { FollowupBox } from './FollowupBox';
import { CLOZE_CHECK_KEY, vocabCheckKey } from './session-bridge';

interface StudyPanelProps {
  sentence: string;
  cardMode: CardTemplateMode;
  payload: EnStudyLlmPayload;
  vocabEntries: CompiledVocabEntry[];
  clozeNote: CompiledNote | null;
  checkedIds: Record<string, boolean>;
  dupStatuses: Record<string, AnkiDupStatus>;
  followups: FollowupTurn[];
  followupBusy: boolean;
  followupError?: AppError | null;
  onToggleNote: (checkKey: string) => void;
  onSetNotesChecked: (keys: readonly string[], checked: boolean) => void;
  onToggleSpeakCard: (itemIndex: number, currentEnabled: boolean) => void;
  onUpdateMeaning: (itemIndex: number, meaning: string) => void;
  onAskFollowup: (question: string) => Promise<boolean>;
}

export function StudyPanel(props: StudyPanelProps) {
  const [quoteExpanded, setQuoteExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(t);
  }, [copied]);

  const isSpeakMode = props.cardMode !== 'classic';
  const isLongQuote = props.sentence.length > 95;
  const allKeys = [
    ...props.vocabEntries.map((e) => vocabCheckKey(e.itemIndex)),
    ...(props.clozeNote ? [CLOZE_CHECK_KEY] : []),
  ];
  const selectedCount = allKeys.filter((k) => props.checkedIds[k]).length;
  const allSelected = allKeys.length > 0 && selectedCount === allKeys.length;

  return (
    <>
      <div class="card">
        <div class="quote-block">
          <div class="between" style="margin-bottom:3px;">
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
                  void navigator.clipboard
                    ?.writeText(props.sentence)
                    .then(() => setCopied(true))
                    .catch(() => {});
                }}
              >
                {copied ? '已复制' : '复制'}
              </button>
            </div>
          </div>
          <div class={`quote-text ${isLongQuote && !quoteExpanded ? 'clamped' : ''}`}>
            {props.sentence}
          </div>
        </div>
        <div style="margin-bottom:5px;">{props.payload.tr}</div>
        {props.payload.gr && (
          <div class="muted">
            {isSpeakMode ? '语境：' : '句法：'}
            {props.payload.gr}
          </div>
        )}
      </div>

      <div class="card">
        <div class="between" style="margin-bottom:6px;">
          <div class="row">
            <strong>{isSpeakMode ? '口语语块' : '候选卡片'}</strong>
            <span class="muted">
              {selectedCount}/{allKeys.length}
            </span>
            {selectedCount > 3 && <span class="pill warn">建议 1–3 张</span>}
          </div>
          {allKeys.length > 1 && (
            <button
              type="button"
              class="link-btn"
              onClick={() => props.onSetNotesChecked(allKeys, !allSelected)}
            >
              {allSelected ? '清空' : '全选'}
            </button>
          )}
        </div>

        <div class="item-list">
          {props.vocabEntries.map(({ note, itemIndex }) => {
            const item = props.payload.items[itemIndex];
            const dup = props.dupStatuses[note.label.toLowerCase()];
            const checkKey = vocabCheckKey(itemIndex);
            const isChecked = Boolean(props.checkedIds[checkKey]);
            const soundMeta = isSpeakMode ? note.fields.SoundTip : note.fields.IPA_POS;
            const speakEnabled = Boolean(note.fields.SpeakPrompt);
            const canEnableSpeak = Boolean(item?.spkZh?.trim() || props.payload.tr.trim());
            const spokenPreview = note.fields.SpokenPlain ?? item?.spk ?? '';
            const showSpokenLine = Boolean(
              spokenPreview && (spokenPreview !== props.sentence || speakEnabled),
            );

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
                    {soundMeta && <span class="muted">{soundMeta}</span>}
                  </label>
                  <div class="row">
                    {isSpeakMode && (
                      <button
                        type="button"
                        class={`chip-toggle ${speakEnabled ? 'on' : ''}`}
                        aria-pressed={speakEnabled}
                        disabled={!speakEnabled && !canEnableSpeak}
                        title="开启后将自动生成 Card 2 场景开口卡（隔天提醒开口说）"
                        onClick={() => props.onToggleSpeakCard(itemIndex, speakEnabled)}
                      >
                        {speakEnabled ? '✓ 含开口卡' : '+ 开口卡'}
                      </button>
                    )}
                    {dup?.sameSentenceExists && <span class="pill warn">同句已入库</span>}
                    {!dup?.sameSentenceExists && dup?.otherSentenceExists && (
                      <span class="pill ok">他句已在库（熟词僻义可勾）</span>
                    )}
                  </div>
                </div>
                <input
                  type="text"
                  class="inline-edit"
                  aria-label={`释义 ${note.label}`}
                  title="点击可直接修改释义"
                  value={item?.m ?? note.fields.MeaningSimple ?? note.fields.MeaningContext ?? ''}
                  onInput={(e) =>
                    props.onUpdateMeaning(itemIndex, (e.target as HTMLInputElement).value)
                  }
                />
                {isSpeakMode && (showSpokenLine || speakEnabled) && (
                  <div class="echo-row">
                    {showSpokenLine && (
                      <div>
                        <span class="muted">口语：</span>
                        {spokenPreview}
                      </div>
                    )}
                    {speakEnabled && note.fields.SpeakPrompt && (
                      <div class="muted" style={showSpokenLine ? 'margin-top:2px;' : undefined}>
                        开口意图：{note.fields.SpeakPrompt}
                      </div>
                    )}
                  </div>
                )}
                {item?.ex && (
                  <div class="muted" style="margin-left:24px;">
                    {item.ex}
                  </div>
                )}
              </div>
            );
          })}

          {props.clozeNote && (
            <div class="item-row">
              <label class="row" style="cursor:pointer;">
                <input
                  type="checkbox"
                  checked={Boolean(props.checkedIds[CLOZE_CHECK_KEY])}
                  onChange={() => props.onToggleNote(CLOZE_CHECK_KEY)}
                />
                <strong>{props.clozeNote.label}</strong>
                <span class="pill">语法挖空</span>
              </label>
              <div class="muted" style="margin-left:24px;">
                {props.clozeNote.fields.RuleSummary}
              </div>
            </div>
          )}
        </div>
      </div>

      <FollowupBox
        hint="按需追问（最多保留 3 轮）"
        placeholder="继续追问口语用法，如：跟同事聊天怎么说更自然？（最多 3 轮）"
        followups={props.followups}
        busy={props.followupBusy}
        error={props.followupError}
        onAsk={props.onAskFollowup}
      />
    </>
  );
}
