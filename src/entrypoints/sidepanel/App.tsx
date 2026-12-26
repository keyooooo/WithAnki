import { useEffect, useRef, useState } from 'preact/hooks';
import { buildOllamaOriginsCommand, type StudyMode } from '../../shared/contracts';
import { CardPreview } from './CardPreview';
import { QueueDrawer } from './QueueDrawer';
import { SettingsDrawer } from './SettingsDrawer';
import { StudyPanel } from './StudyPanel';
import { type StudySessionDeps, useStudySession } from './useStudySession';
import { ZhToEnPanel } from './ZhToEnPanel';

interface AppProps {
  deps?: StudySessionDeps;
  floating?: boolean;
}

function detectFloatingMode(propFloating?: boolean): boolean {
  if (propFloating !== undefined) return propFloating;
  if (typeof window === 'undefined') return false;
  if (new URLSearchParams(window.location.search).get('floating') === '1') return true;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function summarizeImportFooter(
  outcomes: readonly { status: 'imported' | 'duplicate' | 'queued_offline' | 'failed' }[],
): { text: string; tone: 'ok' | 'warn' | '' } {
  let imported = 0;
  let duplicate = 0;
  let queued = 0;
  let failed = 0;
  for (const o of outcomes) {
    if (o.status === 'imported') imported += 1;
    else if (o.status === 'duplicate') duplicate += 1;
    else if (o.status === 'queued_offline') queued += 1;
    else failed += 1;
  }
  const parts: string[] = [];
  if (imported > 0) parts.push(`✓ 导入 ${imported}`);
  if (duplicate > 0) parts.push(`重复 ${duplicate}`);
  if (queued > 0) parts.push(`离线队列 ${queued}`);
  if (failed > 0) parts.push(`失败 ${failed}`);
  const tone = failed > 0 || queued > 0 ? 'warn' : imported > 0 ? 'ok' : '';
  return { text: parts.join(' · ') || '已处理', tone };
}

export function App({ deps, floating }: AppProps) {
  const isFloating = detectFloatingMode(floating);
  const session = useStudySession(deps, isFloating ? 'floating' : 'sidepanel');
  const mainRef = useRef<HTMLElement | null>(null);
  const [view, setView] = useState<'main' | 'queue' | 'settings'>('main');
  const [manualText, setManualText] = useState('');
  const [showManualBox, setShowManualBox] = useState(false);
  const [copiedOllama, setCopiedOllama] = useState(false);

  const hasResult = Boolean(
    (session.mode === 'en_study' && session.enPayload) ||
      (session.mode === 'zh_to_en' && session.zhPayload),
  );
  const hasAzureTts = Boolean(
    session.settings.azureTtsRegion.trim() && session.settings.azureTtsKey.trim(),
  );
  const busyAnalyzing = session.status === 'analyzing' || session.status === 'repairing';
  const extId = typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : undefined;
  const ollamaCmd = buildOllamaOriginsCommand(extId);

  useEffect(() => {
    if (!copiedOllama) return;
    const t = window.setTimeout(() => setCopiedOllama(false), 1500);
    return () => window.clearTimeout(t);
  }, [copiedOllama]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (view !== 'main') {
        setView('main');
        return;
      }
      if (isFloating) {
        window.parent?.postMessage({ source: 'withanki-float', type: 'CLOSE' }, '*');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFloating, view]);

  useEffect(() => {
    if (session.sentence) {
      setShowManualBox(false);
      setManualText('');
    }
  }, [session.sentence]);

  useEffect(() => {
    if (!session.importSummary || !mainRef.current) return;
    mainRef.current.scrollTop = mainRef.current.scrollHeight;
  }, [session.importSummary]);

  const handleModeSwitch = (nextMode: StudyMode) => {
    setView('main');
    if (nextMode === session.mode) return;
    session.setMode(nextMode);
    const targetHasResult =
      (nextMode === 'en_study' && Boolean(session.enPayload)) ||
      (nextMode === 'zh_to_en' && Boolean(session.zhPayload));
    if (!targetHasResult && session.sentence && !manualText.trim()) {
      setManualText(session.sentence);
    }
  };

  const submitManual = (overrideText?: string) => {
    const text = (overrideText ?? manualText).trim();
    if (!text || busyAnalyzing) return;
    setShowManualBox(false);
    setManualText('');
    session.analyzeManualInput(text, session.mode);
  };

  const shouldShowManualForm = !hasResult || showManualBox;
  const footerSummary = session.importSummary
    ? summarizeImportFooter(session.importSummary.outcomes)
    : null;

  return (
    <div class={`shell ${isFloating ? 'floating' : ''}`}>
      <header class="topbar">
        <div class="brand">
          {!isFloating && <span>WithAnki</span>}
          <div
            class="mode-tabs"
            role="tablist"
            aria-label="学习模式"
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                handleModeSwitch(session.mode === 'en_study' ? 'zh_to_en' : 'en_study');
              }
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={session.mode === 'en_study'}
              class={`mode-tab ${session.mode === 'en_study' ? 'active' : ''}`}
              onClick={() => handleModeSwitch('en_study')}
            >
              英文挖句
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={session.mode === 'zh_to_en'}
              class={`mode-tab ${session.mode === 'zh_to_en' ? 'active' : ''}`}
              onClick={() => handleModeSwitch('zh_to_en')}
            >
              中译英文
            </button>
          </div>
        </div>
        <div class="top-actions">
          {hasResult && view === 'main' && (
            <button
              type="button"
              aria-expanded={showManualBox}
              class={`icon-btn ${showManualBox ? 'active' : ''}`}
              onClick={() => {
                if (!showManualBox && !manualText.trim() && session.sentence) {
                  setManualText(session.sentence);
                }
                setShowManualBox((v) => !v);
              }}
            >
              {showManualBox ? '收起' : '输入'}
            </button>
          )}
          <button
            type="button"
            aria-expanded={view === 'queue'}
            class={`icon-btn ${view === 'queue' ? 'active' : ''}`}
            onClick={() => setView(view === 'queue' ? 'main' : 'queue')}
          >
            队列
            {session.queueItems.length > 0 && (
              <span class="badge-dot">{session.queueItems.length}</span>
            )}
          </button>
          <button
            type="button"
            aria-expanded={view === 'settings'}
            class={`icon-btn ${view === 'settings' ? 'active' : ''}`}
            onClick={() => setView(view === 'settings' ? 'main' : 'settings')}
          >
            设置
          </button>
        </div>
      </header>

      <main class="main" ref={mainRef}>
        {view === 'settings' && (
          <SettingsDrawer
            settings={session.settings}
            diagnostics={session.diagnostics}
            isFloating={isFloating}
            onSave={session.persistSettings}
            onClose={() => setView('main')}
            sendMsg={session.sendMsg}
          />
        )}

        {view === 'queue' && (
          <QueueDrawer
            items={session.queueItems}
            onClose={() => setView('main')}
            sendMsg={session.sendMsg}
          />
        )}

        {view === 'main' && (
          <>
            {shouldShowManualForm && (
              <form
                class="card tight"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitManual();
                }}
              >
                <textarea
                  aria-label="输入待分析文本"
                  placeholder={
                    session.mode === 'en_study'
                      ? session.settings.cardMode !== 'classic'
                        ? '粘贴英语句子，提取口语语块与活用句（Ctrl+Enter 分析）'
                        : '粘贴英语句子，提取生词与语法（Ctrl+Enter 分析）'
                      : '输入中文表达，转为地道 Native English（Ctrl+Enter 分析）'
                  }
                  value={manualText}
                  onInput={(e) => setManualText((e.target as HTMLTextAreaElement).value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      submitManual((e.currentTarget as HTMLTextAreaElement).value);
                    }
                  }}
                />
                <div class="between" style="margin-top:7px;">
                  <span
                    class="muted"
                    style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"
                  >
                    {session.settings.model} · {session.settings.deckName}
                  </span>
                  <button
                    type="submit"
                    class="btn primary sm"
                    disabled={busyAnalyzing || !manualText.trim()}
                  >
                    {session.status === 'repairing'
                      ? '修复中...'
                      : session.status === 'analyzing'
                        ? '分析中...'
                        : '立即分析'}
                  </button>
                </div>
              </form>
            )}

            {session.truncated && (hasResult || busyAnalyzing) && (
              <div class="banner warn">
                选中文本超过 600 字符，已自动以选区为中心对称截断以节省 Token。
              </div>
            )}

            {busyAnalyzing && (
              <div class="card">
                <div
                  class={session.status === 'repairing' ? 'banner warn' : 'muted'}
                  style="margin-bottom:8px;"
                >
                  {session.status === 'repairing'
                    ? '检测到输出格式或片段偏差，正在自动执行 1 次定向修复...'
                    : '正在单次调用大模型解析（低 Token 模式）...'}
                </div>
                <div class="skeleton-bar" style="width:92%;margin-bottom:7px;" />
                <div class="skeleton-bar" style="width:74%;margin-bottom:7px;" />
                <div class="skeleton-bar" style="width:58%;" />
              </div>
            )}

            {session.error && (
              <div class="banner err">
                <div style="font-weight:700;margin-bottom:4px;">[{session.error.code}]</div>
                <div>{session.error.message}</div>
                {session.error.detail && (
                  <div
                    class="muted"
                    style="margin-top:4px;word-break:break-all;color:inherit;opacity:0.85;"
                  >
                    {session.error.detail}
                  </div>
                )}
                {session.error.code === 'LLM_ORIGIN_FORBIDDEN' && (
                  <div style="margin-top:8px;">
                    <div class="code-box" style="margin-bottom:6px;">
                      {ollamaCmd}
                    </div>
                    <button
                      type="button"
                      class="btn sm"
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(ollamaCmd)
                          .then(() => {
                            setCopiedOllama(true);
                          })
                          .catch(() => {});
                      }}
                    >
                      {copiedOllama ? '已复制命令' : '复制 Ollama 修复命令'}
                    </button>
                  </div>
                )}
                <div class="row" style="margin-top:8px;">
                  {session.error.code === 'LLM_NOT_CONFIGURED' && (
                    <button type="button" class="btn sm" onClick={() => setView('settings')}>
                      打开设置
                    </button>
                  )}
                  {session.error.retryable &&
                    (session.errorOrigin === 'import'
                      ? session.selectedNotes.length > 0
                      : Boolean(session.sentence)) && (
                      <button
                        type="button"
                        class="btn sm"
                        onClick={() => {
                          if (session.errorOrigin === 'import') {
                            void session.submitImport();
                          } else {
                            session.retryAnalysis();
                          }
                        }}
                      >
                        {session.errorOrigin === 'import' ? '重试导入' : '重试'}
                      </button>
                    )}
                </div>
              </div>
            )}

            {hasResult && session.warnings.length > 0 && (
              <div class="banner warn">部分片段定位已降级，可展开下方「卡片预览」核对。</div>
            )}

            {session.mode === 'en_study' && session.enPayload && (
              <StudyPanel
                key={`${session.analysisGen}:${session.sentence}`}
                sentence={session.sentence}
                cardMode={session.settings.cardMode}
                payload={session.enPayload}
                vocabEntries={session.compiledBundle.vocabEntries}
                clozeNote={session.compiledBundle.clozeNote}
                checkedIds={session.checkedIds}
                dupStatuses={session.dupStatuses}
                followups={session.followups}
                followupBusy={session.followupBusy}
                followupError={session.followupError}
                onToggleNote={session.toggleNote}
                onSetNotesChecked={session.setNotesChecked}
                onToggleSpeakCard={session.toggleSpeakCard}
                onUpdateMeaning={session.updateEnItemMeaning}
                onAskFollowup={session.sendFollowup}
              />
            )}

            {session.mode === 'zh_to_en' && session.zhPayload && (
              <ZhToEnPanel
                key={`${session.analysisGen}:${session.sentence}`}
                chineseSentence={session.sentence}
                cardMode={session.settings.cardMode}
                payload={session.zhPayload}
                primaryNote={session.compiledBundle.primaryZhNote}
                phraseEntries={session.compiledBundle.phraseEntries}
                checkedIds={session.checkedIds}
                zhContextCard={session.speakOpts.zhCtx}
                followups={session.followups}
                followupBusy={session.followupBusy}
                followupError={session.followupError}
                onToggleNote={session.toggleNote}
                onToggleZhContextCard={session.toggleZhContextCard}
                onUpdateEnglish={session.updateZhEnglish}
                onSwapWithAlt={session.swapZhWithAlt}
                onAskFollowup={session.sendFollowup}
              />
            )}

            {session.selectedNotes.length > 0 && (
              <CardPreview
                key={`${session.analysisGen}:${session.sentence}`}
                notes={session.selectedNotes}
                hasAzureTts={hasAzureTts}
                defaultOpen={false}
              />
            )}

            {session.importSummary && (
              <div class="card">
                <strong style="display:block;margin-bottom:6px;">导入结果</strong>
                {session.importSummary.outcomes.map((o) => (
                  <div key={o.noteId} style="margin-bottom:5px;">
                    <div class="between">
                      <span>{o.label}</span>
                      <span
                        class={`pill ${o.status === 'imported' ? 'ok' : o.status === 'failed' || o.status === 'queued_offline' ? 'warn' : ''}`}
                      >
                        {o.status === 'imported'
                          ? '已导入'
                          : o.status === 'duplicate'
                            ? '重复跳过'
                            : o.status === 'queued_offline'
                              ? '已入离线队列'
                              : `失败(${o.errorCode ?? 'ERR'})`}
                      </span>
                    </div>
                    {(o.status === 'queued_offline' || o.status === 'failed') && o.message && (
                      <div class="muted" style="margin-top:2px;">
                        {o.message}
                      </div>
                    )}
                  </div>
                ))}
                {session.importSummary.ttsWarning && (
                  <div class="banner warn" style="margin-top:8px;">
                    Azure TTS 暂不可用（{session.importSummary.ttsWarning}），卡片已自动回退 Anki
                    原生语音。
                  </div>
                )}
                {session.importSummary.showMultiCardTip && (
                  <div class="banner info" style="margin-top:8px;">
                    提示：同一句拆出多张原子卡时，建议在 Anki 牌组选项 →
                    显示顺序中将新卡顺序设为随机，减少同句互相提示。
                  </div>
                )}
              </div>
            )}

            {session.status === 'idle' && !session.enPayload && !session.zhPayload && (
              <div class="empty-state">
                在网页划选英文或中文句子，点击选区上方 Anki 按钮或按 Alt+A 开始。
              </div>
            )}
          </>
        )}
      </main>

      {view === 'main' && hasResult && (
        <footer class="sticky-footer">
          {footerSummary ? (
            <span class={`pill ${footerSummary.tone}`}>{footerSummary.text}</span>
          ) : (
            <div class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              {session.usage
                ? `${session.usage.promptTokens}入 / ${session.usage.completionTokens}出 tok`
                : session.settings.model}
            </div>
          )}
          <button
            type="button"
            class="btn primary sm"
            disabled={session.status === 'importing' || session.selectedNotes.length === 0}
            onClick={() => void session.submitImport()}
          >
            {session.status === 'importing'
              ? '写入中...'
              : `导入 Anki（${session.selectedNotes.length}）`}
          </button>
        </footer>
      )}
    </div>
  );
}
