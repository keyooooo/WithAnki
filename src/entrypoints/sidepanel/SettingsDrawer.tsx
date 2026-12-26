import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { DiagnosticsStore } from '../../core/diagnostics';
import { extractOriginPattern } from '../../core/settings-store';
import {
  buildOllamaOriginsCommand,
  type CardTemplateMode,
  type DisplayMode,
  getPresetById,
  LLM_PROVIDER_PRESETS,
  type LlmProviderPresetId,
  type Result,
  type RuntimeMessage,
  type TriggerPlacement,
  type WithAnkiSettings,
} from '../../shared/contracts';

interface SettingsDrawerProps {
  settings: WithAnkiSettings;
  diagnostics: DiagnosticsStore;
  isFloating?: boolean;
  onSave: (next: WithAnkiSettings) => Promise<void>;
  onClose: () => void;
  sendMsg: <T>(msg: RuntimeMessage) => Promise<Result<T>>;
}

const AZURE_VOICES = [
  'en-US-AvaMultilingualNeural',
  'en-US-AndrewNeural',
  'en-US-JennyNeural',
  'en-GB-SoniaNeural',
  'en-GB-RyanNeural',
];

const AZURE_REGION_RE = /^[a-z0-9-]+$/i;

function isBuiltInLocalHost(originPattern: string): boolean {
  return originPattern === 'http://localhost/*' || originPattern === 'http://127.0.0.1/*';
}

function isRequestableOrigin(originPattern: string): boolean {
  return originPattern.startsWith('https://');
}

export function SettingsDrawer({
  settings,
  diagnostics,
  isFloating = false,
  onSave,
  onClose,
  sendMsg,
}: SettingsDrawerProps) {
  const [draft, setDraft] = useState<WithAnkiSettings>(settings);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [testingAnki, setTestingAnki] = useState(false);
  const prevSettingsRef = useRef<WithAnkiSettings>(settings);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isDirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(settings),
    [draft, settings],
  );

  // Sync draft when settings change externally (e.g. saved in another surface), unless user has unsaved edits.
  useEffect(() => {
    const wasClean = JSON.stringify(draft) === JSON.stringify(prevSettingsRef.current);
    prevSettingsRef.current = settings;
    if (wasClean) {
      setDraft(settings);
    }
  }, [settings]);

  const extId = typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : undefined;
  const ollamaCmd = buildOllamaOriginsCommand(extId);

  const applyPreset = (id: LlmProviderPresetId) => {
    const preset = getPresetById(id);
    setDraft((prev) => ({
      ...prev,
      presetId: preset.id,
      protocol: preset.protocol,
      baseUrl: preset.baseUrl,
      model: preset.defaultModel,
      structuredMode: preset.structuredMode,
    }));
  };

  const handleSave = () => {
    // Request optional host permissions SYNCHRONOUSLY before any await to preserve user gesture.
    const origins = new Set<string>();
    let skippedNonStandardOrigin = false;

    for (const candidateUrl of [draft.baseUrl, draft.ankiUrl]) {
      const origin = extractOriginPattern(candidateUrl);
      if (origin) {
        if (isRequestableOrigin(origin)) origins.add(origin);
        else if (!isBuiltInLocalHost(origin)) skippedNonStandardOrigin = true;
      }
    }

    const region = draft.azureTtsRegion.trim().toLowerCase();
    if (region && AZURE_REGION_RE.test(region)) {
      origins.add(`https://${region}.tts.speech.microsoft.com/*`);
    }
    if (draft.enableDictIpa) {
      origins.add('https://api.dictionaryapi.dev/*');
    }

    let permPromise: Promise<boolean> = Promise.resolve(true);
    if (origins.size > 0 && typeof chrome !== 'undefined' && chrome.permissions?.request) {
      try {
        permPromise = chrome.permissions.request({ origins: [...origins] }).catch(() => false);
      } catch {
        permPromise = Promise.resolve(false);
      }
    }

    void (async () => {
      try {
        const granted = await permPromise;
        await onSave(draft);
        if (!mountedRef.current) return;
        if (skippedNonStandardOrigin) {
          setMsg({
            kind: 'info',
            text: '设置已保存；非 HTTPS 且非本机回环的 HTTP 地址不在扩展声明的权限范围内。',
          });
        } else {
          setMsg(
            granted
              ? { kind: 'ok', text: '设置已保存，域名访问权限已就绪。' }
              : {
                  kind: 'info',
                  text: isFloating
                    ? '设置已保存，但部分域名权限未授予；可点顶部「切换到右侧边栏」按钮再点保存以弹出权限确认。'
                    : '设置已保存，但部分域名权限未授予（发起请求时可能受限）。',
                },
          );
        }
      } catch (err) {
        if (mountedRef.current) {
          setMsg({
            kind: 'err',
            text: `保存设置失败：${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    })();
  };

  const handleTestAnki = () => {
    const ankiOrigin = extractOriginPattern(draft.ankiUrl);
    let permPromise: Promise<boolean> = Promise.resolve(true);
    if (
      ankiOrigin &&
      isRequestableOrigin(ankiOrigin) &&
      typeof chrome !== 'undefined' &&
      chrome.permissions?.request
    ) {
      try {
        permPromise = chrome.permissions.request({ origins: [ankiOrigin] }).catch(() => false);
      } catch {
        permPromise = Promise.resolve(false);
      }
    }

    setTestingAnki(true);
    setMsg(null);
    void (async () => {
      try {
        await permPromise;
        const res = await sendMsg<{ granted: boolean; models: string[] }>({
          type: 'ANKI_TEST_AND_AUTHORIZE',
          payload: { ankiUrl: draft.ankiUrl, ankiApiKey: draft.ankiApiKey },
        });
        if (!mountedRef.current) return;
        if (res.ok) {
          setMsg({
            kind: 'ok',
            text: `AnkiConnect 已连通，${res.data.models.length} 套模板就绪（${res.data.models.join(' / ')}）。`,
          });
        } else {
          const detail = res.error.detail ? ` (${res.error.detail.slice(0, 120)})` : '';
          setMsg({ kind: 'err', text: `[${res.error.code}] ${res.error.message}${detail}` });
        }
      } catch (err) {
        if (mountedRef.current) {
          setMsg({
            kind: 'err',
            text: `检测 AnkiConnect 失败：${err instanceof Error ? err.message : String(err)}`,
          });
        }
      } finally {
        if (mountedRef.current) setTestingAnki(false);
      }
    })();
  };

  const handleCopyText = async (text: string, okText: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (mountedRef.current) setMsg({ kind: 'ok', text: okText });
    } catch {
      if (mountedRef.current) setMsg({ kind: 'info', text: '剪贴板不可用，请手动复制。' });
    }
  };

  const handleCopyDiagnostics = async () => {
    const json = await diagnostics.exportRedactedJson([
      draft.apiKey,
      draft.azureTtsKey,
      draft.ankiApiKey,
    ]);
    await handleCopyText(json, '已复制脱敏诊断 JSON 到剪贴板（已移除全部 API Key）。');
  };

  return (
    <div class="card settings-wrap">
      <div class="between" style="margin-bottom:8px;">
        <div class="row">
          <strong>设置</strong>
          {isDirty && <span class="pill warn">未保存</span>}
        </div>
        <button type="button" class="btn sm" onClick={onClose}>
          返回
        </button>
      </div>

      <h3 class="section-label">界面与触发</h3>
      <div class="field-grid">
        <div class="field-group">
          <label for="wa-display-mode">弹窗形态</label>
          <select
            id="wa-display-mode"
            value={draft.displayMode}
            onChange={(e) =>
              setDraft({
                ...draft,
                displayMode: (e.target as HTMLSelectElement).value as DisplayMode,
              })
            }
          >
            <option value="floating">页内悬浮窗（推荐）</option>
            <option value="sidepanel">浏览器右侧边栏</option>
          </select>
        </div>

        <div class="field-group">
          <label for="wa-trigger-pos">划词按钮位置</label>
          <select
            id="wa-trigger-pos"
            value={draft.triggerPlacement}
            onChange={(e) =>
              setDraft({
                ...draft,
                triggerPlacement: (e.target as HTMLSelectElement).value as TriggerPlacement,
              })
            }
          >
            <option value="above">选区上方（避开底部栏）</option>
            <option value="below">选区下方</option>
            <option value="hidden">隐藏（仅 Alt+A / 右键）</option>
          </select>
        </div>
      </div>

      <label class="row" style="margin-bottom:4px;cursor:pointer;">
        <input
          type="checkbox"
          checked={draft.triggerRequireAlt}
          onChange={(e) =>
            setDraft({ ...draft, triggerRequireAlt: (e.target as HTMLInputElement).checked })
          }
        />
        <span class="muted">仅按住 Alt 键划词时显示按钮</span>
      </label>

      <h3 class="section-label">大模型接口</h3>
      <div class="field-grid">
        <div class="field-group">
          <label for="wa-preset">服务商预设</label>
          <select
            id="wa-preset"
            value={draft.presetId}
            onChange={(e) =>
              applyPreset((e.target as HTMLSelectElement).value as LlmProviderPresetId)
            }
          >
            {LLM_PROVIDER_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        <div class="field-group">
          <label for="wa-model">模型名称</label>
          <input
            id="wa-model"
            type="text"
            value={draft.model}
            onInput={(e) => setDraft({ ...draft, model: (e.target as HTMLInputElement).value })}
          />
        </div>
      </div>

      <div class="field-group">
        <label for="wa-baseurl">API Base URL</label>
        <input
          id="wa-baseurl"
          type="text"
          value={draft.baseUrl}
          onInput={(e) => setDraft({ ...draft, baseUrl: (e.target as HTMLInputElement).value })}
        />
      </div>

      <div class="field-group">
        <label for="wa-apikey">API Key（本地 Ollama 可留空）</label>
        <input
          id="wa-apikey"
          type="password"
          value={draft.apiKey}
          placeholder="sk-..."
          onInput={(e) => setDraft({ ...draft, apiKey: (e.target as HTMLInputElement).value })}
        />
      </div>

      {draft.presetId === 'ollama' && (
        <div class="banner info" style="margin-bottom:8px;">
          <div class="between" style="margin-bottom:4px;">
            <span>本地 Ollama 需放行扩展 Origin：</span>
            <button
              type="button"
              class="btn sm"
              onClick={() => void handleCopyText(ollamaCmd, '已复制 Ollama 启动命令。')}
            >
              复制命令
            </button>
          </div>
          <div class="code-box">{ollamaCmd}</div>
        </div>
      )}

      <label class="row" style="margin-bottom:4px;cursor:pointer;">
        <input
          type="checkbox"
          checked={draft.sessionOnlyKeys}
          onChange={(e) =>
            setDraft({ ...draft, sessionOnlyKeys: (e.target as HTMLInputElement).checked })
          }
        />
        <span class="muted">高敏模式：API Key 仅存内存（重启浏览器后清空）</span>
      </label>

      <h3 class="section-label">桌面端 Anki</h3>
      <div class="field-grid">
        <div class="field-group">
          <label for="wa-anki-url">AnkiConnect 地址</label>
          <input
            id="wa-anki-url"
            type="text"
            value={draft.ankiUrl}
            onInput={(e) => setDraft({ ...draft, ankiUrl: (e.target as HTMLInputElement).value })}
          />
        </div>

        <div class="field-group">
          <label for="wa-deck">默认目标牌组</label>
          <input
            id="wa-deck"
            type="text"
            value={draft.deckName}
            onInput={(e) => setDraft({ ...draft, deckName: (e.target as HTMLInputElement).value })}
          />
        </div>
      </div>

      <div class="field-grid">
        <div class="field-group">
          <label for="wa-card-mode">卡片模板体系</label>
          <select
            id="wa-card-mode"
            value={draft.cardMode}
            onChange={(e) =>
              setDraft({
                ...draft,
                cardMode: (e.target as HTMLSelectElement).value as CardTemplateMode,
              })
            }
          >
            <option value="speak_chunk">口语语块双轨（推荐 · SpeakChunk v2）</option>
            <option value="classic">经典阅读与语法（TSC + Cloze）</option>
          </select>
        </div>

        <div class="field-group">
          <label for="wa-anki-key">AnkiConnect API Key（未启用留空）</label>
          <input
            id="wa-anki-key"
            type="password"
            value={draft.ankiApiKey}
            onInput={(e) =>
              setDraft({ ...draft, ankiApiKey: (e.target as HTMLInputElement).value })
            }
          />
        </div>
      </div>

      <div class="row" style="margin-bottom:4px;">
        <button type="button" class="btn sm" disabled={testingAnki} onClick={handleTestAnki}>
          {testingAnki ? '连接中...' : '授权并测试 AnkiConnect（自动建模板）'}
        </button>
      </div>

      <h3 class="section-label">语音与词典（可选）</h3>
      <div class="field-grid">
        <div class="field-group">
          <label for="wa-az-region">Azure TTS 区域</label>
          <input
            id="wa-az-region"
            type="text"
            placeholder="eastus / japaneast"
            value={draft.azureTtsRegion}
            onInput={(e) =>
              setDraft({ ...draft, azureTtsRegion: (e.target as HTMLInputElement).value })
            }
          />
        </div>

        <div class="field-group">
          <label for="wa-az-voice">英文神经语音</label>
          <select
            id="wa-az-voice"
            value={draft.azureTtsVoice}
            onChange={(e) =>
              setDraft({ ...draft, azureTtsVoice: (e.target as HTMLSelectElement).value })
            }
          >
            {AZURE_VOICES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div class="field-group">
        <label for="wa-az-key">Azure Speech Key（留空自动回退模板原生 TTS）</label>
        <input
          id="wa-az-key"
          type="password"
          value={draft.azureTtsKey}
          onInput={(e) => setDraft({ ...draft, azureTtsKey: (e.target as HTMLInputElement).value })}
        />
      </div>

      {!draft.azureTtsKey.trim() && (
        <div class="muted" style="margin-bottom:8px;">
          未填 Azure Key 时自动回退 Anki 原生 <code>{'{{tts en_US}}'}</code>；Linux 桌面端如需原生
          TTS 可在 Anki 安装插件 <code>391644525</code>。
        </div>
      )}

      <label class="row" style="margin-bottom:4px;cursor:pointer;">
        <input
          type="checkbox"
          checked={draft.enableDictIpa}
          onChange={(e) =>
            setDraft({ ...draft, enableDictIpa: (e.target as HTMLInputElement).checked })
          }
        />
        <span class="muted">异步查免费词典补全 IPA 音标（0 Token）</span>
      </label>

      <div class="settings-sticky-bar">
        {msg && <div class={`banner ${msg.kind}`}>{msg.text}</div>}
        <div class="between">
          <button type="button" class="btn primary sm" onClick={handleSave}>
            {isDirty ? '保存并申请权限 *' : '保存并申请权限'}
          </button>
          <button type="button" class="btn sm" onClick={() => void handleCopyDiagnostics()}>
            复制脱敏诊断
          </button>
        </div>
      </div>
    </div>
  );
}
