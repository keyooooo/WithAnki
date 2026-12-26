# WithAnki 架构与设计说明

这篇文档面向维护者和希望了解内部机制的读者，说明 WithAnki 如何控制包体和 Token 消耗、如何用确定性代码替代大模型手写 HTML，以及页内悬浮窗的安全与并发边界。

## 设计约束与门禁

项目在 [AGENTS.md](../AGENTS.md) 里定了核心工程门禁，全部由 `pnpm check` 自动校验并在合并前执行独立代码审查：

| 约束维度 | 硬性指标 | 当前基线 |
| --- | --- | --- |
| 扩展总包体与依赖 | `.output/chrome-mv3` 未压缩 ≤ 250 KB，0 `.wasm`，0 `.map`，禁重型依赖，内容脚本零密钥隔离 | **192.81 KB**（`content.js` 22.89 KB，由 `scripts/check-bundle-size.mjs` 强制守门） |
| LLM Token 控制 | 单次结构化输出 + 确定性编译，异常路径最多 1 次修复；英文 System Prompt ≤ 200 tokens | 4 套 System Prompt（口语双轨 / 经典 × 英汉双向）均低于 200 tokens，单测守门 |
| Anki 模板安全 | 4 套固定模板（5 张卡片模板）零 `<script>`，双暗黑类名，不覆盖用户自定义 CSS | 4 套模板全部由单测校验字段、双暗黑选择器与零脚本 |
| 源码规模与测试 | 单文件原则 ≤ 400 行，硬上限 500 行（自动守门）；全隔离单元测试 | 全仓 `src/` 最大文件 **496 行**；**18 个测试文件 / 88 条用例** |

体积压在 200 KB 以内，核心取舍有三点：界面使用 Preact 11 并关闭 `preact/compat` 兼容层；网页注入脚本 `content.ts` 保持零框架原生 TypeScript 且只引用无密钥的 `src/shared/ui-prefs.ts`；大模型、Azure TTS 和 AnkiConnect 全部用原生 `fetch` 配合统一的超时封装 `src/core/http-timeout.ts` 实现，不引入任何第三方 AI 或 TTS SDK。

日常开发可先用 `pnpm typecheck && pnpm lint` 和单文件 `pnpm vitest run` 做快速验证，合并前统一跑齐 `pnpm check`（完整命令清单见 [README.md](../README.md#开发命令)）。

## 请求与编译流水线

WithAnki 没有采用多轮自主 Tool-Calling Agent 循环，而是把任务拆成「大模型负责语言理解、本地代码负责定位与排版」两段：

```mermaid
flowchart LR
  A["网页划选文本<br/>content.ts"] --> B["整句补全与长度钳制<br/>sentence.ts"]
  B --> C["单次 LLM 结构化输出<br/>llm-client.ts"]
  C --> D["JSON 清洗与字段校验<br/>llm-validation.ts"]
  D --> E["确定性区间与双轨编译<br/>text-match.ts / speak-compiler.ts / compiler.ts"]
  E -- "定位失败或 JSON 异常<br/>(最多 1 次)" --> C
  E -- "校验通过" --> F["预览 / 异步查重与 IPA"]
  F --> G["建表预检 → TTS 缓存 → 批量写入<br/>import-orchestrator.ts"]
  G -- "Anki 正常" --> H["AnkiConnect v6"]
  G -- "Anki 离线或锁表" --> I["离线队列<br/>chrome.storage.local"]
```

### 1. 选区捕获与整句补全

`src/core/sentence.ts` 会先统一常见排版符号（弯引号、不间断空格 `\u00A0`、换行与连续空白），再沿着所在块级元素向前后寻找句子边界。断句逻辑会跳过 `Dr.`、`Mr.`、`U.S.`、`e.g.`、`i.e.` 等常见缩写、闭合引号以及小数点数字，避免把完整句子切碎。

超过 600 字符的长段会以用户选区为中心向两侧对称截断，再根据中英文字符构成自动判断进入 `en_study` 还是 `zh_to_en`。

### 2. 低 Token 结构化调用与单次修复

`src/core/llm-client.ts` 与 `src/core/llm-providers.ts` 统一封装了 OpenAI 兼容、Anthropic 和 Gemini 三套协议，并为每次外部请求设置 45 秒超时保护：

- **提示词精简**：4 套英文 System Prompt 估算均在 200 tokens 以内。对 `json_object` 和 Anthropic 模式，提示词附带紧凑 JSON 示例替代完整 JSON Schema，大幅减少输入 token，同时满足 DeepSeek `json_object` 模式的约束。
- **防截断与容错解析**：分析调用的输出上限设为 3072 tokens（对 OpenAI `o1`/`o3`/`o4`/`gpt-5` 推理系列自动改用 `max_completion_tokens` 且省略 `temperature`），仅对支持 `thinkingBudget` 的 Gemini 2.5 Flash 系列显式关闭思考预算并过滤 `part.thought` 块。解析前 `llm-validation.ts` 会先剥离推理模型输出的 `<think>...</think>` 块，再提取合法 JSON。
- **最多一次定向修复**：首轮返回 JSON 无法解析、字段缺失或片段定位失败时，才触发至多 1 次修复请求（透传 `AbortSignal`）。若修复轮未改善结果，自动回退保留更优的首轮结果；首轮因 `json_object` 偶发空回包失败时，修复轮自动省略 `response_format`。

### 3. 确定性区间与口语双轨编译器

大模型只返回原句中出现的纯文本片段和从 1 开始计数的出现序号（例如 `{ "t": "take", "n": 1 }` 表示第 1 次出现的 `take`），绝不直接生成 HTML、字符下标或 Anki 挖空标记。

- **公共匹配引擎（`src/core/text-match.ts`）**：统一负责词边界定位、区间校验、HTML 转义与重名键消歧。英文学习模式（`en_study`）严格拒绝重叠区间以保证准确高亮；中译英模式（`zh_to_en`）对多个候选短语按最长优先策略保留非重叠区间，生成 `<mark class="wa-hl">` 标记。语法挖空模式会对 `{`、`}`、`:` 做数字实体转义，防止与 Anki `{{c1::...}}` 语法冲突。
- **口语双轨编译（`src/core/speak-compiler.ts` + `src/core/speak-cue.ts`）**：默认把语块编译为 `WithAnki_SpeakChunk_v2`，由纯确定性逻辑根据目标语块生成 Card 2 开口提示脚手架（`SpeakCueHint`），并自动控制 `EnableContextCard` 与 `SpeakPrompt` 开关以决定单 note 生成 1 张还是 2 张卡片。
- **写入边界转义（`src/core/anki-client.ts`）**：明文展示字段在 UI 内存状态中保持纯文本，在真正调用 AnkiConnect 写入前统一转义 `&`、`<`、`>`，兼顾 Preact 预览与 Anki HTML 渲染安全。

### 4. 导入编排与音频复用

`src/core/import-orchestrator.ts` 在用户点击导入时按以下顺序运行：

1. **确保牌组与模板就绪**：自动创建缺失的目标牌组，并只校验/补建缺失的 Note Type（不覆写用户已有样式）。
2. **批量重复预检**：先调用 `canAddNotesWithErrorDetail` 识别哪些卡片已存在于目标牌组（含子牌组），已重复的卡片直接标记跳过，避免为重复句浪费 TTS 额度。
3. **按句去重合成并缓存音频**：对真正需要写入的卡片，按句子文本与解析后的音色名生成确定性文件名 `wa_tts_<hash12>.mp3`。若配置了 Azure TTS 且 Anki 媒体库未缓存，则请求一次 MP3 并写入媒体库；口语双轨卡同时支持原句音轨（`AudioContext`）与口语句音轨（`AudioSpoken`），文本相同时复用同一文件。TTS 失败时自动回退 Anki 原生 `{{tts}}`，不中断制卡。
4. **写入与离线兜底**：逐张提交 `addNote`。遇到 Anki 未启动或编辑器锁表等可重试错误时，自动转存到 `OfflineQueueStore`（`chrome.storage.local` 串行队列，上限 500 条，按 `牌组 + NoteId` 去重）并更新扩展角标；离线补推时遇到 Anki 不可达立即短路保留未同步项。

## Anki 卡片模板

4 套固定模板定义在 [src/shared/speak-template.ts](../src/shared/speak-template.ts) 与 [src/shared/templates.ts](../src/shared/templates.ts)，字段常量和哈希去重键公式集中在 [src/shared/contracts.ts](../src/shared/contracts.ts)。

| Note Type 名称 | 卡型数量 | 用途 | 唯一去重键（首字段） |
| --- | --- | --- | --- |
| `WithAnki_SpeakChunk_v2`（默认） | 双轨条件卡（Card 1 `ContextShadow` + Card 2 `SceneSpeak`） | 英文语块听句跟读与中英双向场景开口表达 | 英文：`ChunkKey = chunk \| #sha256(句)[0:6]`；中译英：`zh2en \| #sha256(中文\|英文)[0:8]` |
| `WithAnki_TSC_v1`（经典） | 普通卡 | 英文挖句的生词、熟词僻义与短语识别 | `TargetKey = lemma \| #sha256(句)[0:6]` |
| `WithAnki_GrammarCloze_v1`（经典） | Cloze 卡（`isCloze: true`） | 英文句法结构、固定搭配与虚拟语气挖空 | `ClozeKey = cloze \| #sha256(句\|spans)[0:8]` |
| `WithAnki_ZhToEn_v1`（经典） | 普通卡 | 正面中文、背面地道英文与语音的主动回忆 | `SourceKey = zh2en \| #sha256(中文\|英文)[0:8]` |

几项关键设计取舍：

- **同句防重、跨句保留熟词僻义**：首字段把语块/词元与规范化原句的 6 位哈希拼在一起。同一句话里的同一个表达不会重复建卡，但出现在另一句不同语境里时可以合法建立新卡；同一分析批内若意外产生同键条目，本地编译器自动追加序号消歧。
- **同句关联标签**：同一句话拆出的多张卡片统一打上 `wa::grp::<hash8>` 标签，方便在 Anki 浏览器里按原句检索，首次单句导入多张卡时界面也会提醒开启新卡随机顺序。
- **零脚本跨端样式**：4 套模板均不使用 `<script>`，暗黑模式同时匹配 `.nightMode, .night_mode` 与 `.nightMode .card, .night_mode .card`，背面解析区采用原生 `<details>` 折叠（`<summary>` 点击高度 ≥ 44px，兼顾移动端触控）。

## 悬浮窗与安全边界

WithAnki 在 Manifest V3 中划分了三层执行上下文，刻意把网页环境与敏感凭据隔离开。

### 网页内容脚本（`content.ts` + `floating-overlay.ts`）

网页侧使用 `closed` Shadow DOM 渲染 26px 划词按钮和 396px 宽的悬浮窗外框（均设置 `:host { all: initial; color-scheme: light dark; }`），隔离宿主页样式与脚本探针，并对所有点击、拖拽和键盘交互强制校验 `e.isTrusted`，防止宿主网页通过合成事件操控扩展窗口。内容脚本只引用无密钥的 `src/shared/ui-prefs.ts`，构建门禁会检查 `content.js` 确保零密钥字段、`localhost` 地址或设置键泄露。

悬浮窗内部通过 `<iframe src="sidepanel.html?floating=1">` 承载真实学习面板。`wxt.config.ts` 将 `web_accessible_resources` 收敛到仅暴露 `sidepanel.html`（仅匹配 `http(s)` 并启用 `use_dynamic_url: true`）。外框监听的 `postMessage` 关闭事件必须同时满足 `e.source === iframe.contentWindow` 且 `e.origin` 属于允许的扩展源集合，否则一律拒绝。

### 学习界面（`sidepanel/`）

同一套 Preact 界面同时服务于悬浮窗 iframe 和 Chrome 右侧边栏。界面运行在扩展自身源下，直接向大模型接口发起 `fetch`，避免 Chrome MV3 Service Worker 在 30 秒空闲后休眠导致慢请求断流；设置保存时的 `chrome.permissions.request()` 也在点击事件首行同步触发，保证浏览器保留用户手势上下文。

当悬浮窗和侧边栏同时打开，或多个标签页都固定了悬浮窗时，待消费选区会附带 `targetSurface` 和 `tabId`（`hostTabId` 未能确认时 fail-closed，避免跨标签误消费）。从悬浮窗切换到侧边栏时，通过显式的 `DOCK_HANDOFF` 会话信号交接当前学习状态；设置变更通过 `chrome.storage.onChanged` 在双端实时同步。

### 后台 Service Worker（`background.ts` + `background-rpc.ts` + `routing-guards.ts`）

后台统一代理 AnkiConnect、Azure TTS、Free Dictionary 与离线队列操作（并发同步时对删改队列动作加互斥保护，返回 `QUEUE_SYNC_BUSY`），并处理右键菜单、`Alt+A` 快捷键和页面路由。右键菜单 ID 直接编码当前展示形态，保证在需要打开侧边栏的路径上能在事件首行同步调用 `chrome.sidePanel.open({ windowId })` 而不丢失用户手势。

`isTrustedExtensionSender` 只放行来自本扩展侧边栏或扩展源悬浮窗 iframe 的特权 RPC；`isPdfOrRestrictedUrl` 会把 `.pdf`、`/pdf/`（如 arXiv / OpenReview）、浏览器内置页和扩展商店自动路由到 Chrome 侧边栏。普通网页悬浮窗注入失败时，后台会把目标改写为 `sidepanel` 并点亮角标兜底。

## 目录结构

```text
src/
├── shared/
│   ├── ui-prefs.ts          # 无密钥悬浮窗偏好与选区长度上限（供 content.ts 安全引用）
│   ├── contracts.ts         # 配置类型、消息协议、错误码、超时、字段常量与哈希键公式
│   ├── presets.ts           # 11 家 LLM 服务商预设
│   ├── prompts.ts           # 4 套极简英文 System Prompt、JSON Schema 与紧凑示例
│   ├── speak-template.ts    # 默认 WithAnki_SpeakChunk_v2 双轨零 JS Anki 模板
│   ├── templates.ts         # 经典 3 套零 JS Anki 模板定义与全量汇总
│   └── hash.ts              # 轻量纯 TS SHA-256 实现
├── core/
│   ├── sentence.ts          # 句界补全、缩写豁免、600 字截断与中英文检测
│   ├── text-match.ts        # 公共区间定位、高亮/Cloze 转义与重名键消歧
│   ├── compiler.ts          # 经典 3 类卡片确定性编译器
│   ├── speak-compiler.ts    # 口语双轨卡片确定性编译器（中英双向）
│   ├── speak-cue.ts         # Card 2 开口提示脚手架确定性生成器
│   ├── http-timeout.ts      # 统一外部 fetch 超时与外部 AbortSignal 组合封装
│   ├── llm-client.ts        # 单次结构化分析、单次定向修复与追问上限控制
│   ├── llm-providers.ts     # OpenAI 兼容 / Anthropic / Gemini 协议适配
│   ├── llm-validation.ts    # <think> 与代码块清洗、平衡 JSON 提取与字段校验
│   ├── anki-client.ts       # AnkiConnect v6 客户端（含写入边界 HTML 转义与超时）
│   ├── tts-client.ts        # Azure Neural TTS F0 REST 客户端
│   ├── dict-client.ts       # Free Dictionary 异步 IPA 查询（1500 ms 超时）
│   ├── queue-store.ts       # chrome.storage.local 跨牌组去重串行离线队列
│   ├── import-orchestrator.ts # 建表预检、双音轨音频复用、批量写入与失败转离线编排
│   ├── settings-store.ts    # 持久化/高敏内存分仓存储、字段校验与无密钥 UI_PREFS 镜像
│   ├── diagnostics.ts       # 串行写入、预脱敏环形诊断日志（最近 50 条）
│   ├── floating-layout.ts   # 悬浮按钮避让坐标与悬浮窗视口钳制算法
│   ├── floating-overlay.ts  # closed Shadow DOM 可拖动/可固定/可复位悬浮窗控制器
│   ├── routing-guards.ts    # 扩展源 RPC 校验与 PDF/受限页识别
│   └── background-rpc.ts    # 后台特权 RPC、队列互斥保护与角标状态更新
└── entrypoints/
    ├── content.ts           # 网页划词捕获、选区上方触发胶囊与悬浮窗宿主
    ├── background.ts        # MV3 生命周期、快捷键、右键菜单与消息路由
    └── sidepanel/           # Preact 学习界面（App、useStudySession、useSessionLifecycle 等）
tests/                       # Vitest 单元测试与 happy-dom UI 集成测试（18 文件 / 88 用例）
scripts/check-bundle-size.mjs # 250 KB 包体、零 WASM/Map、内容脚本隔离、依赖与 500 行门禁
```

早期立项调研和已归档的规格书保留在 [前期技术调研报告](research/2026-12-17-browser-llm-anki-english-tool.md) 与 [MVP 规格书（已归档）](archive/2026-12-17-withanki-mvp-spec.md)，供追溯架构演进背景。
