import { useEffect, useState } from 'preact/hooks';
import type { DiagnosticsStore } from '../../core/diagnostics';
import { extractOriginPattern } from '../../core/settings-store';
import {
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

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const extId =
    typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : '<YOUR_EXT_ID>';
  const ollamaCmd = `OLLAMA_ORIGINS="chrome-extension://${extId}" ollama serve`;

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

    const region = draft.azureTtsRegion.trim();
    if (region && AZURE_REGION_RE.test(region)) {
      origins.add(`https://${region}.tts.speech.microsoft.com/*`);
    }
    if (draft.enableDictIpa) {
      origins.add('https://api.dictionaryapi.dev/*');
    }

    let permPromise: Promise<boolean> = Promise.resolve(true);
    if (origins.size > 0 && typeof chrome !== 'undefined' && chrome.permissions?.request) {
      permPromise = chrome.permissions.request({ origins: [...origins] }).catch(() => false);
    }

    void (async () => {
      const granted = await permPromise;
      await onSave(draft);
      if (skippedNonStandardOrigin) {
        setMsg({
          kind: 'info',
          text: '设置已保存；注意非 HTTPS 且非本机回环的 HTTP 地址不在扩展声明的权限范围内。',
        });
      } else {
        setMsg(
          granted
            ? { kind: 'ok', text: '设置已保存，域名访问权限已就绪。' }
            : {
                kind: 'info',
                text: isFloating
                  ? '设置已保存，但部分域名权限未授予；可点顶部 ◫ 切到右侧边栏再点保存以弹出权限确认。'
                  : '设置已保存，但部分域名权限未授予（发起请求时可能受限）。',
              },
        );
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
      permPromise = chrome.permissions.request({ origins: [ankiOrigin] }).catch(() => false);
    }

    setTestingAnki(true);
    setMsg(null);
    void (async () => {
      await permPromise;
      const res = await sendMsg<{ granted: boolean; models: string[] }>({
        type: 'ANKI_TEST_AND_AUTHORIZE',
        payload: { ankiUrl: draft.ankiUrl, ankiApiKey: draft.ankiApiKey },
      });
      setTestingAnki(false);
      if (res.ok) {
        setMsg({
          kind: 'ok',
          text: `AnkiConnect 授权通过，3 套零 JS 模板已就绪（${res.data.models.join(' / ')}）。`,
        });
      } else {
        const detail = res.error.detail ? ` (${res.error.detail.slice(0, 120)})` : '';
        setMsg({ kind: 'err', text: `[${res.error.code}] ${res.error.message}${detail}` });
      }
    })();
  };

  const handleCopyText = async (text: string, okText: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMsg({ kind: 'ok', text: okText });
    } catch {
      setMsg({ kind: 'info', text: '剪贴板不可用，请手动复制。' });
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
    <div class="card">
      <div class="between" style="margin-bottom:10px;">
        <strong>设置与诊断</strong>
        <button type="button" class="btn sm" onClick={onClose}>
          返回
        </button>
      </div>

      {msg && (
        <div class={`banner ${msg.kind}`} style="margin-bottom:10px;">
          {msg.text}
        </div>
      )}

      <div class="field-group">
        <label for="wa-display-mode">弹窗形态（网页划句默认打开方式）</label>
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
          <option value="floating">页内悬浮窗口（推荐，不挤压网页排版、可拖动/固定）</option>
          <option value="sidepanel">浏览器右侧边栏</option>
        </select>
      </div>

      <div class="field-group">
        <label for="wa-trigger-pos">划词悬浮按钮位置（防与 Read Frog 等插件重叠）</label>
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
          <option value="above">选区上方（默认，避开 Read Frog 底部工具条）</option>
          <option value="below">选区下方</option>
          <option value="hidden">隐藏悬浮按钮（仅用 Alt+A 快捷键或右键菜单）</option>
        </select>
      </div>

      <label class="row" style="margin-bottom:10px;cursor:pointer;">
        <input
          type="checkbox"
          checked={draft.triggerRequireAlt}
          onChange={(e) =>
            setDraft({ ...draft, triggerRequireAlt: (e.target as HTMLInputElement).checked })
          }
        />
        <span class="muted">零打扰模式：仅按住 Alt 键划词时显示悬浮按钮</span>
      </label>

      <hr style="border:0;border-top:1px solid var(--border);margin:10px 0;" />

      <div class="field-group">
        <label for="wa-preset">大模型服务商预设（覆盖常见英语/翻译插件主流接口）</label>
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
        <label for="wa-baseurl">API Base URL</label>
        <input
          id="wa-baseurl"
          type="text"
          value={draft.baseUrl}
          onInput={(e) => setDraft({ ...draft, baseUrl: (e.target as HTMLInputElement).value })}
        />
      </div>

      <div class="field-group">
        <label for="wa-model">模型名称（Model ID）</label>
        <input
          id="wa-model"
          type="text"
          value={draft.model}
          onInput={(e) => setDraft({ ...draft, model: (e.target as HTMLInputElement).value })}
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
        <div class="banner info" style="margin-bottom:10px;">
          <div class="between" style="margin-bottom:4px;">
            <span>本地 Ollama 需放行扩展 Origin（防 403）：</span>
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

      <label class="row" style="margin-bottom:12px;cursor:pointer;">
        <input
          type="checkbox"
          checked={draft.sessionOnlyKeys}
          onChange={(e) =>
            setDraft({ ...draft, sessionOnlyKeys: (e.target as HTMLInputElement).checked })
          }
        />
        <span class="muted">高敏模式：API Key 仅存内存（重启浏览器自动清除）</span>
      </label>

      <hr style="border:0;border-top:1px solid var(--border);margin:10px 0;" />

      <div class="field-group">
        <label for="wa-anki-url">AnkiConnect 地址（默认本机 8765）</label>
        <input
          id="wa-anki-url"
          type="text"
          value={draft.ankiUrl}
          onInput={(e) => setDraft({ ...draft, ankiUrl: (e.target as HTMLInputElement).value })}
        />
      </div>

      <div class="field-group">
        <label for="wa-anki-key">AnkiConnect API Key（未启用请留空）</label>
        <input
          id="wa-anki-key"
          type="password"
          value={draft.ankiApiKey}
          onInput={(e) => setDraft({ ...draft, ankiApiKey: (e.target as HTMLInputElement).value })}
        />
      </div>

      <div class="field-group">
        <label for="wa-deck">默认目标牌组（Deck）</label>
        <input
          id="wa-deck"
          type="text"
          value={draft.deckName}
          onInput={(e) => setDraft({ ...draft, deckName: (e.target as HTMLInputElement).value })}
        />
      </div>

      <div class="row" style="margin-bottom:12px;">
        <button type="button" class="btn sm" disabled={testingAnki} onClick={handleTestAnki}>
          {testingAnki ? '连接中...' : '授权并测试 AnkiConnect（自动建模板）'}
        </button>
      </div>

      <hr style="border:0;border-top:1px solid var(--border);margin:10px 0;" />

      <div class="field-group">
        <label for="wa-az-region">Azure Speech TTS 区域（可选，F0 免费 50 万字符/月）</label>
        <input
          id="wa-az-region"
          type="text"
          placeholder="如 eastus / japaneast"
          value={draft.azureTtsRegion}
          onInput={(e) =>
            setDraft({ ...draft, azureTtsRegion: (e.target as HTMLInputElement).value })
          }
        />
      </div>

      <div class="field-group">
        <label for="wa-az-key">Azure Speech Key（留空则自动回退模板原生 TTS）</label>
        <input
          id="wa-az-key"
          type="password"
          value={draft.azureTtsKey}
          onInput={(e) => setDraft({ ...draft, azureTtsKey: (e.target as HTMLInputElement).value })}
        />
      </div>

      <div class="field-group">
        <label for="wa-az-voice">Azure 英文神经语音</label>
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

      {!draft.azureTtsKey.trim() && (
        <div class="banner warn" style="margin-bottom:10px;">
          未配置 Azure TTS 时将使用 Anki 模板原生 <code>{'{{tts en_US}}'}</code> 兜底； Linux 桌面端
          Anki 默认无内置语音，建议配置免费 Azure F0 或在 Anki 安装插件 <code>391644525</code>。
        </div>
      )}

      <label class="row" style="margin-bottom:12px;cursor:pointer;">
        <input
          type="checkbox"
          checked={draft.enableDictIpa}
          onChange={(e) =>
            setDraft({ ...draft, enableDictIpa: (e.target as HTMLInputElement).checked })
          }
        />
        <span class="muted">异步查询免费词典补全单词 IPA 音标（0 Token，不阻塞首屏）</span>
      </label>

      <div class="between">
        <button type="button" class="btn primary" onClick={handleSave}>
          保存并申请权限
        </button>
        <button type="button" class="btn sm" onClick={() => void handleCopyDiagnostics()}>
          复制脱敏诊断
        </button>
      </div>
    </div>
  );
}
