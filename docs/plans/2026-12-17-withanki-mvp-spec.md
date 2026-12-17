# WithAnki MVP 里程碑开发规格（L3 · 内审修订版）

- 日期：2026-12-17
- 复杂度级别：`L3 里程碑规格`（从零搭建多子系统 MV3 浏览器扩展、新数据契约与打包体积门禁）
- 上游调研依据：[2026-12-17-browser-llm-anki-english-tool.md](../research/2026-12-17-browser-llm-anki-english-tool.md)
- 已核实本地环境与依赖：`node v24.22.2`、`pnpm 10.33.0`、`npm 11.19.1`、Linux；目标工作区 `/home/qiezige/projects/WithAnki` 尚未初始化 Git 仓库；核心包已核实存在（`wxt@0.21.5`、`preact@11.3.0`、`@preact/preset-vite@2.10.6`、`vitest@5.1.2`、`happy-dom@21.0.4`、`@biomejs/biome@2.6.11`）。
- 两条项目级硬约束：
  1. **软件体积要小**：Chrome MV3 正式构建产物 `.output/chrome-mv3` 全目录（含 `manifest.json`、图标、JS/CSS/HTML，未压缩总大小）**≤ 250 KB**，**0 个 `.wasm`**、**0 个 `.map`**，图标总计 ≤ 15 KB。
  2. **LLM Token 消耗要少**：主链路采用「单次低 Token LLM Structured Output（关 Thinking、极简英文指令输出中文字段）+ 后置确定性代码校验与轻工具补齐」，绝不做默认多轮 Tool-Calling Agent Loop。常规短句（150–300 字符）目标 **Input ~450–650 / Output ~200–350 tokens**；600 字符满额长句验收红线 **Input ≤ 850 / Output ≤ 400 tokens**。

---

## 一、外部可见变化（端到端用户旅程）

1. **网页划句与防竞态唤起**：
   - 在普通网页或子 iframe 中选中一段英语句子（或单个生词，`mouseup` 时立刻自动向前后扩句并缓存快照，避开 `Dr.`/`U.S.`/`e.g.`/`3.14` 等误断句），选区旁弹出极简原生悬浮按钮「WithAnki」（按钮监听 `mousedown` 调 `preventDefault()` 保住选区，坐标做视口防裁切 clamp）。
   - **三条清晰触发入口**：
     - **页内悬浮按钮 / 快捷键 `Alt+A`**：`background.ts` 首行同步按 `{ windowId }` 调用 `chrome.sidePanel.open()`，并同步把带递增 `requestId` 的 `pendingSelection` 写入 `chrome.storage.session`（同时注册 `openPanelOnActionClick: true`）。若因 Service Worker 冷启动导致悬浮按钮触发抛用户手势异常，仍落盘 `pendingSelection`、点亮扩展图标角标，并在页面弹 2 秒轻提示「已抓取句子，点右上角图标打开」；快捷键路径直接读取各 frame 最近活跃选区缓存，避免多 iframe 空选区覆盖真实选区。
     - **Chrome 内置 PDF Viewer 兜底**：由于 PDFium 禁止注入 Content Script，**PDF 页面明确仅通过右键菜单「用 WithAnki 学习选中内容」（`info.selectionText`）触发**（`Alt+A` 不适用于内置 PDF）。
   - Side Panel 挂载时主动读取 `pendingSelection` 并订阅 `chrome.storage.session.onChanged`（按 `requestId` 去重），彻底消除冷启动首句丢失问题；同时将最新 `ready` 会话快照存于 `chrome.storage.session`，误关或重开面板不丢已耗 Token 的分析结果。
2. **单次低 Token 拆解 + 后置异步补齐 + 人机选词**：
   - Side Panel 立即展示原句，并直接向用户配置的 LLM 发起 **1 次**紧凑 JSON 请求（规避 MV3 Service Worker 30 秒空闲回收断流）。
   - 几秒内先渲染核心结果：整句自然中文译文 + 一句话句法骨架 + 1–5 个候选生词/搭配 + 可选 1 条语法 Cloze 建议。
   - **后置 0 Token 异步补齐（不阻塞首屏）**：仅针对 LLM 返回的这 1–5 个规范词元 `items[].k`，后台并发执行：
     - **1 次** AnkiConnect `findNotes` 查询，精准区分「同句已入库（禁重）」与「他句已在库（默认不勾，熟词僻义可手动勾）」两种徽章；
     - 仅对**单词元**（跳过多词习语）异步查 Free Dictionary API 补充权威 IPA 音标（1.5 秒超时即放弃，不打爆外部接口）。
   - 用户可勾选/取消条目、微调释义（单句勾选 > 3 项显示 i+1 拆卡轻提示）；如需深挖语法可在底部输入框**主动追问**（最多保留最近 3 轮、普通文本流、`max_tokens: 300`，默认不烧 Token）。
3. **预览卡片与后台原子编排入库**：
   - 侧边栏实时预览最终编译出的 Anki 正反面卡面（含高亮与背面折叠语法区）。
   - 点击「导入 Anki」后，Side Panel 将确认后的单次载荷 `IMPORT_BATCH` 交给 `background.ts` 完整编排（即使中途关闭侧边栏也不会半落库或丢卡）：
     - **Anki 桌面端在线**：幂等校验/创建固定模板与牌组 → `canAddNotesWithErrorDetail` 过滤出真正可新增的 `addableNotes`（若全重复直接结束，**0 次 TTS**）→ 如配置了 Azure TTS 且 `addableNotes` 非空，按整句确定性文件名查 `getMediaFilesNames` 去重，不存在时仅合成并 `storeMediaFile` **1 次**，同句全部生词卡与语法卡**共享同一 `[sound:...]`** → 逐条 `addNote` 落库并回传逐条明细（单句导入 ≥ 2 张卡时给一次性指引，建议在 Anki 牌组选项开启随机新卡顺序，绝不篡改 FSRS 调度字段）。
     - **Anki 桌面端离线**：直接存入 `chrome.storage.local` 离线待同步队列（仅存纯文本卡片，不提前调 TTS），顶部显示待同步角标；打开 Anki 后点击「一键同步队列」统一按上述流程补合成音频并补推。
4. **设置与实时脱敏诊断抽屉**：
   - 配置 LLM Provider（OpenAI-Compatible / Anthropic / Gemini / 本地 Ollama）、Base URL / Model / API Key（支持「仅本次会话存内存」高敏开关）、可选 Azure Speech Region & Key、默认 Deck 与 AnkiConnect 地址。
   - 在点击设置页「保存 / 测试连接」按钮的**同步首行**触发 `chrome.permissions.request()` 申请对应域名权限，并支持一键触发 AnkiConnect `requestPermission` 弹窗授权（免手改 JSON）；针对本地 Ollama 常见的 `Origin` 403 拦截，自动检测并展示一键可复制的 `OLLAMA_ORIGINS="chrome-extension://<id>"` 修复命令。
   - 展示最近调用的 Token 统计与结构化诊断日志（写入 `chrome.storage.session` 50 条环缓，**入队前即脱敏**全部 API Key 与鉴权头），支持一键复制脱敏诊断包。

---

## 二、改动范围、模块边界与本期明确不做

### 1. 代码目录与职责切分（单文件目标 ≤ 300 行，硬上限 400 行）

| 路径 | 承担行为与职责边界 |
| :--- | :--- |
| `.gitignore`、`package.json`、`wxt.config.ts`、`tsconfig.json`、`vitest.config.ts`、`biome.json`、`public/icon/{16,32,48,128}.png` | Git 忽略规则、WXT + `@preact/preset-vite`（关闭 `reactAliasesEnabled` 剔除 `preact/compat`，正式构建 `sourcemap: false`）、TypeScript、Vitest（`happy-dom`）、Biome 单一静态检查与极简扩展图标（总计 ≤ 15 KB） |
| `src/shared/contracts.ts` | **单一来源（SSOT）**：配置 Schema、消息协议、`pendingSelection` 与会话快照契约、LLM 极简输出 Schema 与 Provider 协议映射、稳定错误码 `ErrorCode`、Anki Note Type 名称/字段/哈希键公式、显式状态机类型 |
| `src/shared/templates.ts` | 固化 `WithAnki_TSC_v1`（`isCloze: false`）与 `WithAnki_GrammarCloze_v1`（`isCloze: true`，正反面 `{{cloze:ClozeText}}`）零 JS HTML 模板与双暗黑类名 CSS |
| `src/core/sentence.ts` | 扩句边界提取（内置英文常见缩写/小数点负向规则）、空白/排版字符归一化、超 600 字符时**以选中文本为中心向两侧对称截断**（不截断单词中间） |
| `src/core/compiler.ts` | 零 Token 确定性编译器：先在归一化纯文本上计算 `surface_spans` 半开区间 `[start, end)`（词边界精确 → 词边界忽略大小写 → 非单词字符起止放宽）、拒绝交叉重叠后再切片 HTML 转义包 `<mark>`；清洗 `::`/`}}` 拼 `{{c1::...::hint}}`（`clz.sp` 最多 2 项共用 `c1`）；生成 `TargetKey` / `ClozeKey` / 音频确定性文件名 |
| `src/core/llm-client.ts` | 极简原生 `fetch` 适配器（零重型 SDK）：OpenAI-Compatible（`json_schema` 降级 `json_object`）、Anthropic（自动附 `anthropic-dangerous-direct-browser-access: true`）、Gemini（`responseJsonSchema` + `thinkingBudget: 0`）；统一汇总 Token；仅编译器报 `SPAN_MATCH_FAILED` 或 `LLM_SCHEMA_INVALID` 时最多触发 1 次极短定向修复；识别 `localhost/127.0.0.1` 403 返回 `LLM_ORIGIN_FORBIDDEN`；支持最多 3 轮、`max_tokens: 300` 的主动追问 |
| `src/core/anki-client.ts` | AnkiConnect 薄适配层（抽象 `AnkiTransport` 接口，MVP 统一走 **Legacy v6** 覆盖 100% 新旧插件，零双协议漂移与包体膨胀）：`requestPermission`、幂等建牌组/模板（已存在同名模板只校验必需字段齐全，**绝不覆盖用户自改 CSS**）、`findNotes` 跨句查重、`canAddNotesWithErrorDetail` 精确防重、`getMediaFilesNames` + `storeMediaFile` 音频去重写入、`addNote` 逐条落库与编辑器写锁识别 |
| `src/core/tts-client.ts` | ~25 行原生 `fetch` 调用 Azure Speech REST API 发 3 行 SSML 取 MP3（零 SDK）；任意失败返回 `TTS_FAILED_FALLBACK` 降级标记，绝不阻断制卡 |
| `src/core/dict-client.ts` | 轻量 Free Dictionary API 客户端（仅查单个词元，1.5s 超时放弃），异步补齐权威 IPA 音标 |
| `src/core/queue-store.ts` | 基于 `chrome.storage.local` 的有界 JSON 离线待同步队列（上限 500 条，经 `background.ts` 串行队列防并发写覆盖），仅存纯文本卡片与幂等键 |
| `src/core/diagnostics.ts` | 基于 `chrome.storage.session` 的固定 50 条结构化诊断环缓（跨 Side Panel/SW 共享、免疫 SW 休眠），**写入前即强制脱敏**全部 API Key 与鉴权头，提供一键导出 |
| `src/entrypoints/content.ts` | **零框架 Vanilla TS** + Shadow DOM 悬浮按钮，`mouseup` 缓存扩句快照并上报最近活跃 `frameId`，按钮 `mousedown` `preventDefault()` 保选区，手势受限时展示 2 秒轻提示 |
| `src/entrypoints/background.ts` | 注册 `openPanelOnActionClick: true`、右键菜单（PDF 兜底）与 `Alt+A` 快捷键；同步首行 `sidePanel.open({ windowId })` + 写 `pendingSelection`；统一执行 `IMPORT_BATCH` 与队列同步；代理 AnkiConnect / Azure TTS / Dictionary 请求 |
| `src/entrypoints/sidepanel/` | 拆分为职责单一的 Preact 子模块：`index.html`、`main.tsx`、`App.tsx`、`useStudySession.ts`（状态机 Hook + 会话快照恢复）、`StudyPanel.tsx`（解析/勾选/i+1 提示/追问）、`CardPreview.tsx`（正反预览）、`QueueDrawer.tsx`（离线队列与补推）、`SettingsDrawer.tsx`（配置/同步权限申请/Anki 授权/诊断导出） |
| `scripts/check-bundle-size.mjs` | 正式构建体积门禁：校验 `.output/chrome-mv3` 全目录未压缩体积 ≤ 250 KB、0 个 `.wasm`、0 个 `.map`，打印按文件降序体积明细 |
| `tests/**/*.test.ts` | 全隔离单测与状态机/组件集成测（不访问外网、不碰真实 Anki、不触发系统权限弹窗） |

### 2. 显式状态机（禁止堆砌零散布尔开关）

- **学习会话主状态机（`StudySessionState`，持久化快照到 `chrome.storage.session`）**：
  - `idle` → `analyzing`（持 `AbortController`，新划句立即中止前序请求）→（如校验彻底失败则进入 `repairing` 最多 1 次）→ `ready`（立即渲染首屏，异步回填 `ankiLookupStatus` 与 `dictIpa`，支持可选追问）→ `importing`（向 `background.ts` 提交 `IMPORT_BATCH`）→ `completed`（逐条结果：`imported` / `duplicate` / `queued_offline` / `failed`）或 `error(ErrorCode)`。
- **离线队列条目状态机（`QueueItemStatus`）**：
  - `pending` → `syncing` → `synced` / `duplicate_skipped` / `failed(lastErrorCode, retryCount)`。

### 3. 本期明确不做（严禁顺手蔓延）

- **不做 `.apkg` 浏览器打包导出**（剔除 `sql.js` WASM，死守 ≤ 250 KB 体积红线）。
- **不做多轮自主 Tool-Calling Agent Loop**（死守低 Token 红线）。
- **不做 AnkiConnect 双协议并行实现**（MVP 统一 Legacy v6，保留 `AnkiTransport` 接口留待将来需要时扩展 `/api/v1`）。
- **不做内置本地词典、本地 TTS 模型或离线词频大包**。
- **不做整页双语翻译、YouTube 字幕轨专项解析、封闭 Shadow DOM 穿透或扩展内置 FSRS 复习**。
- **首版不做 Firefox / Safari 真机打包验收**（架构用 WXT 保留跨浏览器能力，首版聚焦 Chrome/Chromium MV3）。

---

## 三、关键取舍、核心契约与生产级边界

### 1. 核心数据与判重契约（单一来源 `src/shared/contracts.ts`）

- **两层判重语义彻底分离**：
  1. **精确幂等防重（Anki 首字段，由 `canAddNotesWithErrorDetail` 拦截重复）**：
     - `WithAnki_TSC_v1` 首字段：`TargetKey = "${normLemma} | #${sha256(normSentence).slice(0, 6)}"`
     - `WithAnki_GrammarCloze_v1` 首字段：`ClozeKey = "cloze | #${sha256(normSentence + '|' + normSpans).slice(0, 8)}"`
     - 效果：同一句同一个词绝不重复入库；**不同句中的同一个词允许入库**（支持熟词僻义）。
  2. **跨句「已在库」徽章（仅用于 UI 默认取消勾选提示）**：
     - 在 LLM 返回 1–5 个 `items[].k` 后，调 AnkiConnect `findNotes` 查询 `note:"WithAnki_TSC_v1" "TargetDisplay:${escape(lemma)}"`，清晰标记「同句已入库（禁重）」vs「他句已在库（熟词僻义可勾）」。
- **同句多卡共享音频与分组标签**：
  - 确定性音频文件名：`wa_tts_${sha256(normSentence + '|' + voiceName).slice(0, 12)}.mp3`。先查 `getMediaFilesNames`，不存在时只调 1 次 Azure TTS + `storeMediaFile`，同句全部 TSC 与 Cloze 卡片共享同一个 `[sound:...]`。
  - 同句拆出的多条 Note 统一打 Anki 标签 `wa::grp::<sha256(normSentence).slice(0, 8)>`；**绝不调 `setDueDate` 篡改 FSRS 新卡排程**。

### 2. 极简低 Token LLM 输出契约与 Provider 协议

- **System Prompt 规则**：采用**极简英文系统提示词（静态硬红线 ≤ 200 tokens）**，明确要求用简体中文输出 `tr`/`gr`/`m`/`ex`/`h`/`r`，不重复复述 JSON Schema 描述。
- **紧凑 JSON Schema（严禁输出 HTML、字符偏移量或 `{{c1::}}`）**：

```json
{
  "tr": "整句自然中文译文",
  "gr": "整句核心句法骨架（1-2句纯文本）",
  "items": [
    {
      "k": "规范词元或搭配，如 take ... for granted",
      "pos": "n./v./adj./phr./idiom",
      "m": "当前语境一句话精准释义",
      "sp": [{ "t": "take", "n": 1 }, { "t": "for granted", "n": 1 }],
      "ex": "可选用法提醒（≤30字）"
    }
  ],
  "clz": {
    "sp": [{ "t": "did we realize", "n": 1 }],
    "h": "倒装语序",
    "r": "Not until 置句首主句部分倒装"
  }
}
```

- **多 Provider 结构化与关 Thinking 契约**：
  - **OpenAI-Compatible（含 OpenAI / DeepSeek / OpenRouter / Ollama）**：OpenAI 默认 `response_format: { type: "json_schema", json_schema: { strict: true, ... } }`，DeepSeek/Ollama/兼容中转自动回退 `response_format: { type: "json_object" }`；显式关闭 thinking/reasoning 参数。
  - **Anthropic**：携带 `anthropic-dangerous-direct-browser-access: true`，禁用 `thinking`，采用官方 JSON 结构化输出（不靠重型 `tool_use` 额外吃 300 tokens；若兼容旧版模型则走严格 JSON 指令 + 校验）。
  - **Gemini**：使用 `responseMimeType: "application/json"` + `responseJsonSchema`，并显式传 `thinkingConfig: { thinkingBudget: 0 }`。

### 3. 三套固定零 JS Anki 模板契约（`src/shared/templates.ts`）

- **字段类型分工明确**：
  - 编译后安全 HTML 字段（仅由 `compiler.ts` 生成）：`SentenceMarked`、`GrammarNotes`、`ClozeText`、`GrammarDetails`、`EnglishMarked`、`NuanceNotes`；
  - 严禁含任何 HTML 标签的纯文本字段：`TargetKey`、`TargetDisplay`、`SentencePlain`、`MeaningContext`、`IPA_POS`、`SentenceTrans`、`SourceMeta`、`ClozeKey`、`RuleSummary`、`AudioSentence`、`SourceKey`、`ChinesePrompt`、`RegisterHint`。
- **`WithAnki_TSC_v1`（`isCloze: false`，英文生词/搭配主力卡）**：字段顺序锁定 `TargetKey`、`TargetDisplay`、`SentenceMarked`、`SentencePlain`、`MeaningContext`、`IPA_POS`、`AudioSentence`、`GrammarNotes`、`SentenceTrans`、`SourceMeta`。
- **`WithAnki_GrammarCloze_v1`（`isCloze: true`，英文语法挖空卡）**：字段顺序锁定 `ClozeKey`、`ClozeText`、`SentencePlain`、`RuleSummary`、`GrammarDetails`、`AudioSentence`、`SourceMeta`，正反面使用 `{{cloze:ClozeText}}`。
- **`WithAnki_ZhToEn_v1`（`isCloze: false`，中文表达 → Native English 主动回忆卡）**：
  - 字段顺序锁定：`SourceKey`（`zh2en | #${sha256(normZh + '|' + normEn).slice(0, 8)}`）、`ChinesePrompt`（正面原中文表达）、`RegisterHint`（正面语域提示，如 `casual` / `neutral` / `formal`）、`EnglishMarked`（背面地道英文句子，关键地道短语高亮 `<mark class="wa-hl">`）、`SentencePlain`（背面纯英文句子，供检索与 TTS 朗读）、`AudioSentence`（共享 Azure Neural MP3 或模板 `{{tts en_US}}` 兜底）、`NuanceNotes`（背面 `<details>` 折叠的地道用法解释、短语清单与可选备选表达 `alt`）、`SourceMeta`。
  - 触发方式：自动识别选中文本语言（CJK 占比 ≥ 25% 或 CJK ≥ 4 且大于拉丁字母半数自动切入 `zh_to_en`，侧边栏支持一键切换 `英文挖句 / 中译地道英文`）。
  - 紧凑 JSON 契约：`{ en, alt, reg, nu, hl: [{ t, n, m }] }`；与英文模式共用确定性区间高亮器 `compiler.ts`，且用户可额外勾选 `hl[]` 顺手生成同句共享音频的 `WithAnki_TSC_v1` 卡片。
- **主流英语插件常用 LLM API 预设（仅占 ~1 KB，复用 3 套底层协议适配器）**：
  - `openai-compatible` 协议：OpenAI、DeepSeek、OpenRouter、SiliconFlow（硅基流动）、Qwen DashScope（通义千问）、Zhipu GLM（智谱）、Moonshot Kimi、Ollama（本地）、自定义 OpenAI 兼容中转；
  - `anthropic` 协议：Anthropic Claude（自动附 `anthropic-dangerous-direct-browser-access: true`）；
  - `gemini` 协议：Google Gemini（`responseJsonSchema` + `thinkingBudget: 0`）。
- **跨端渲染与语音兜底**：
  - 零 `<script>` 标签；暗黑样式双匹配 `.nightMode, .night_mode`；背面 `<details><summary>` 点击高度 ≥ 44px。
  - 音频模板条件降级：`{{#AudioSentence}}{{AudioSentence}}{{/AudioSentence}}{{^AudioSentence}}{{tts en_US voices=Apple_Samantha,Microsoft_Zira:SentencePlain}}{{/AudioSentence}}`。
  - **Linux 桌面端提示**：设置页未配置 Azure Key 时显式提示「Linux 版 Anki 无内置 `{{tts}}` 语音，建议免费申请 Azure F0 Key 或在 Anki 安装插件 `391644525`」。

### 4. 稳定错误码、权限与安全边界

- **结构化错误码（`ErrorCode`）**：`SELECTION_EMPTY`、`SELECTION_TOO_LONG`、`SIDE_PANEL_GESTURE_REQUIRED`、`HOST_PERMISSION_DENIED`、`LLM_NOT_CONFIGURED`、`LLM_AUTH_FAILED`、`LLM_ORIGIN_FORBIDDEN`、`LLM_RATE_LIMITED`、`LLM_NETWORK_ERROR`、`LLM_SCHEMA_INVALID`、`SPAN_MATCH_FAILED`、`ANKI_UNREACHABLE`、`ANKI_PERMISSION_DENIED`、`ANKI_MODEL_SCHEMA_MISMATCH`、`ANKI_EDITOR_LOCKED`、`ANKI_DUPLICATE`、`ANKI_UNKNOWN_ERROR`、`TTS_FAILED_FALLBACK`、`QUEUE_STORAGE_ERROR`。
- **权限矩阵（`wxt.config.ts`）**：
  - `permissions`: `["sidePanel", "contextMenus", "storage", "activeTab"]`；
  - `host_permissions`: `["http://127.0.0.1:8765/*", "http://localhost:8765/*"]`；
  - `optional_host_permissions`: `["https://*/*", "http://localhost/*", "http://127.0.0.1/*"]`（覆盖云端 LLM、Azure TTS、Free Dictionary 与本地 Ollama，全部在设置页点击事件首行同步申请）。
- **密钥与脱敏**：API Key 仅存 `chrome.storage.local`（或可选仅存内存 `chrome.storage.session`），绝不写 `sync` 或网页 `localStorage`；诊断事件在写入环缓前即脱敏全部密钥与鉴权头。

---

## 四、分批实施计划与分层验证标准

### 1. 三批次渐进交付（每批独立可测、可构建）

| 批次 | 目标与允许新建/修改范围 | 阶段可验证成果 |
| :--- | :--- | :--- |
| **Batch 1：工程基建 + SSOT 契约 + 确定性引擎 + 体积门禁** | 初始化 Git；新建 `.gitignore`、`package.json`、`wxt.config.ts`、`tsconfig.json`、`vitest.config.ts`、`biome.json`、`public/icon/*`、最小 `src/entrypoints/background.ts` 桩、`src/shared/contracts.ts`、`src/shared/templates.ts`、`src/core/sentence.ts`、`src/core/compiler.ts`、`src/core/diagnostics.ts`、`scripts/check-bundle-size.mjs` 及 `tests/core/*.test.ts` | 扩句（含缩写/对称截断）、纯文本区间高亮编译（含不连续短语/标签名防自破坏/重叠拒绝）、Cloze 清洗、`isCloze` 模板与 System Prompt 静态 Token 预算单测全绿；`pnpm build && node scripts/check-bundle-size.mjs` 首次跑通 |
| **Batch 2：外部集成层与离线队列** | 新建 `src/core/anki-client.ts`、`src/core/llm-client.ts`、`src/core/tts-client.ts`、`src/core/dict-client.ts`、`src/core/queue-store.ts` 及全 Mock 隔离测试 `tests/clients/*.test.ts` | AnkiConnect Legacy v6（授权、模板校验不覆写 CSS、两层判重、音频去重共享、编辑器锁）、三家 LLM 适配（关 Thinking、Anthropic header、Ollama 403、至多 1 次修复、追问上限）、Azure TTS 降级、`chrome.storage.local` 串行队列全部转绿 |
| **Batch 3：MV3 闭环 UI + 后台编排 + 全量门禁** | 新建/完善 `src/entrypoints/content.ts`、`src/entrypoints/background.ts`、`src/entrypoints/sidepanel/**` 及状态机/组件集成测 `tests/ui/*.test.ts` | 冷启动 `pendingSelection` 不丢句、悬浮按钮手势降级、PDF 右键菜单、单次低 Token 拆解 + 后置补齐、后台 `IMPORT_BATCH` 抗关窗、离线队列补推、脱敏诊断导出全闭环打通，打包总大小 ≤ 250 KB |

### 2. 分层验证标准

- **L0 秒级静态检查（编码途中随时跑）**：
  - `pnpm typecheck`（`tsc --noEmit`）
  - `pnpm lint`（`biome check .`）
- **L1 局部快测（每批写完跑，严禁触网/碰真实 Anki/弹系统窗）**：
  - `pnpm vitest run <目标测试文件>`
  - **必测核心不变量**：
    1. 不连续短语（`take ... for granted`）、同词多次出现（`n=2`）、词形恰好是 `"mark"`/`"class"`、弯引号/多空白均正确输出安全 `<mark>` 且零篡改原句；交叉重叠 span 被拒；
    2. 英文缩写（`Dr.`、`U.S.`、`e.g.`、`3.14`）不误断句；超 600 字符以选区为中心对称截断；
    3. 含 `<script>`、`::`、`}}` 的输入彻底转义/清洗，`clz.sp` 多片段共用 `c1`；
    4. 静态 Token 预算断言：英文 System Prompt 估算 ≤ 200 tokens，整体 Prompt+Schema 满足短句 450–650 / 满额 600 字符 ≤ 850 tokens 上限；
    5. 损坏 `surface_spans` 触发 `repairing` 最多 1 次，仍失败回落 `ready` 允许人工修正；新划句立即 `abort` 前序请求；
    6. 导入编排顺序校验：全重复时 `ttsClient` 调用次数为 **0**；同句 3 张新卡仅调 **1 次** Azure TTS 并共享同一 `[sound:...]`；Anki 离线转入 `chrome.storage.local` 队列且重复提交幂等；
    7. 冷启动竞态测：`background` 先写 `pendingSelection` 后 `SidePanel` 延迟挂载能消费首条划句且不重复触发；
    8. 脱敏日志写入前即清除所有 API Key 与鉴权头，导出结果中无任何明文密钥。
- **L2 合并门禁（全部批次完成后统一跑一次，核验真实退出码 0 与机器摘要）**：
  - `pnpm typecheck && pnpm lint && pnpm vitest run && pnpm build && node scripts/check-bundle-size.mjs`
  - **体积硬指标**：`.output/chrome-mv3` 全目录未压缩大小 **≤ 250 KB**，`.wasm` = **0**，`.map` = **0**。
- **L3 真机验收清单（合并后本机手动跑一次）**：
  1. Chrome 145+ 开启 `#local-network-access-check`，验证设置页同步申请权限 + 一键授权 AnkiConnect 弹窗并建出两套模板；
  2. 在英文网页（含普通段与 iframe）及内置 PDF 页（右键菜单）实测含 2 个生词 + 1 个语法点的长难句，核验实际返回 Token 与冷启动首句零丢失；
  3. 模拟关闭 Anki 入离线队列，再打开 Anki 一键补推，验证无重复入库且音频同句共享；
  4. 在 Anki 桌面端（浅色 + 暗黑模式）与手机端检查高亮对比度、背面 `<details>` 折叠热区以及 Azure MP3 / 原生 `{{tts}}` 语音播报。
