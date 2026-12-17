import { useEffect, useRef, useState } from 'preact/hooks';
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
  const extId =
    typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : '<YOUR_EXT_ID>';
  const ollamaCmd = `OLLAMA_ORIGINS="chrome-extension://${extId}" ollama serve`;

  useEffect(() => {
    if (!isFloating) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      window.parent?.postMessage({ source: 'withanki-float', type: 'CLOSE' }, '*');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFloating]);

  useEffect(() => {
    if (!session.importSummary || !mainRef.current) return;
    mainRef.current.scrollTop = mainRef.current.scrollHeight;
  }, [session.importSummary]);

  const shouldShowManualForm = !isFloating || !hasResult || showManualBox;
  const footerSummary = session.importSummary
    ? summarizeImportFooter(session.importSummary.outcomes)
    : null;

  return (
    <div class={`shell ${isFloating ? 'floating' : ''}`}>
      <header class="topbar">
        <div class="brand">
          {!isFloating && <span>WithAnki</span>}
          <div class="mode-tabs" role="tablist" aria-label="学习模式">
            <button
              type="button"
              role="tab"
              aria-selected={session.mode === 'en_study'}
              class={`mode-tab ${session.mode === 'en_study' ? 'active' : ''}`}
              onClick={() => session.setMode('en_study')}
            >
              英文挖句
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={session.mode === 'zh_to_en'}
              class={`mode-tab ${session.mode === 'zh_to_en' ? 'active' : ''}`}
              onClick={() => session.setMode('zh_to_en')}
            >
              中译英文
            </button>
          </div>
        </div>
        <div class="top-actions">
          {isFloating && hasResult && view === 'main' && (
            <button type="button" class="icon-btn" onClick={() => setShowManualBox((v) => !v)}>
              {showManualBox ? '收起输入' : '输入'}
            </button>
          )}
          <button
            type="button"
            class="icon-btn"
            onClick={() => setView(view === 'queue' ? 'main' : 'queue')}
          >
            队列
            {session.queueItems.length > 0 && (
              <span class="badge-dot">{session.queueItems.length}</span>
            )}
          </button>
          <button
            type="button"
            class="icon-btn"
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
                class="card"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!manualText.trim() || busyAnalyzing) return;
                  setShowManualBox(false);
                  session.analyzeManualInput(manualText, session.mode);
                }}
              >
                <div class="between" style="margin-bottom:6px;">
                  <span class="muted">在网页划句（或右键 PDF），也可直接粘贴：</span>
                  {session.usage && (
                    <span class="pill">
                      {session.usage.promptTokens}入 / {session.usage.completionTokens}出 tok
                    </span>
                  )}
                </div>
                <textarea
                  placeholder={
                    session.mode === 'en_study'
                      ? '粘贴一段英语句子，一键提取生词与语法...'
                      : '输入一句中文表达，转成地道 Native English 并制卡...'
                  }
                  value={manualText}
                  onInput={(e) => setManualText((e.target as HTMLTextAreaElement).value)}
                />
                <div class="between" style="margin-top:8px;">
                  <span class="muted">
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

            {session.truncated && (
              <div class="banner warn">
                选中文本超过 600 字符，已自动以选区为中心对称截断以节省 Token。
              </div>
            )}

            {session.status === 'analyzing' && (
              <div class="banner info">正在单次调用大模型解析（低 Token 模式）...</div>
            )}

            {session.status === 'repairing' && (
              <div class="banner warn">检测到输出格式或片段偏差，正在自动执行 1 次定向修复...</div>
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
                  {session.error.retryable && session.sentence && (
                    <button type="button" class="btn sm" onClick={session.retryAnalysis}>
                      重试
                    </button>
                  )}
                </div>
              </div>
            )}

            {session.warnings.length > 0 && (
              <div class="banner warn">部分片段定位已降级，请导入前在下方预览核对。</div>
            )}

            {session.mode === 'en_study' && session.enPayload && (
              <StudyPanel
                sentence={session.sentence}
                payload={session.enPayload}
                vocabEntries={session.compiledBundle.vocabEntries}
                clozeNote={session.compiledBundle.clozeNote}
                checkedIds={session.checkedIds}
                dupStatuses={session.dupStatuses}
                followups={session.followups}
                followupBusy={session.followupBusy}
                onToggleNote={session.toggleNote}
                onUpdateMeaning={session.updateEnItemMeaning}
                onAskFollowup={session.sendFollowup}
              />
            )}

            {session.mode === 'zh_to_en' && session.zhPayload && (
              <ZhToEnPanel
                chineseSentence={session.sentence}
                payload={session.zhPayload}
                primaryNote={session.compiledBundle.primaryZhNote}
                phraseEntries={session.compiledBundle.phraseEntries}
                checkedIds={session.checkedIds}
                followups={session.followups}
                followupBusy={session.followupBusy}
                onToggleNote={session.toggleNote}
                onUpdateEnglish={session.updateZhEnglish}
                onSwapWithAlt={session.swapZhWithAlt}
                onAskFollowup={session.sendFollowup}
              />
            )}

            {session.selectedNotes.length > 0 && (
              <>
                <CardPreview notes={session.selectedNotes} hasAzureTts={hasAzureTts} />
                {!isFloating && (
                  <button
                    type="button"
                    class="btn primary"
                    disabled={session.status === 'importing'}
                    onClick={() => void session.submitImport()}
                  >
                    {session.status === 'importing'
                      ? '正在写入 Anki...'
                      : `导入 Anki（${session.selectedNotes.length} 张卡）`}
                  </button>
                )}
              </>
            )}

            {session.importSummary && (
              <div class="card">
                <strong style="display:block;margin-bottom:6px;">导入结果</strong>
                {session.importSummary.outcomes.map((o) => (
                  <div class="between" key={o.noteId} style="margin-bottom:4px;">
                    <span>{o.label}</span>
                    <span
                      class={`pill ${o.status === 'imported' ? 'ok' : o.status === 'failed' ? 'warn' : ''}`}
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
              <div class="muted" style="text-align:center;padding:16px 8px;">
                选中网页英文长难句（学习生词+语法）或中文句子（转 Native English），点击选区上方
                Anki 按钮或按 Alt+A 开始。
              </div>
            )}
          </>
        )}
      </main>

      {isFloating && view === 'main' && hasResult && (
        <footer class="sticky-footer">
          {footerSummary ? (
            <span class={`pill ${footerSummary.tone}`}>{footerSummary.text}</span>
          ) : (
            <div class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              {session.usage
                ? `${session.usage.promptTokens}入/${session.usage.completionTokens}出 · ${session.settings.model}`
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
