# WithAnki 架构与设计说明

这篇文档面向维护者和希望了解内部机制的读者，说明 WithAnki 如何控制包体和 Token 消耗、如何用确定性代码替代大模型手写 HTML，以及页内悬浮窗的安全与并发边界。

## 设计约束与门禁

项目在 [AGENTS.md](../AGENTS.md) 里定了 4 条工程门禁（前 3 项由 `pnpm check` 自动校验，第 4 项在代码审查中把关）：

| 约束维度 | 硬性指标 | 当前基线（`main`） |
| --- | --- | --- |
| 扩展总包体 | `.output/chrome-mv3` 未压缩 ≤ 250 KB，0 `.wasm`，0 `.map` | **149.91 KB**（由 `scripts/check-bundle-size.mjs` 检查） |
| LLM Token 控制 | 单次结构化输出 + 确定性编译，异常路径最多 1 次修复；英文 System Prompt ≤ 200 tokens | `en_study`（英文挖句）/ `zh_to_en`（中译英文）均低于 200 tokens，单测守门 |
| Anki 模板安全 | 3 套固定模板零 `<script>`，双暗黑类名（`.nightMode` / `.night_mode`），不覆盖用户自定义 CSS | 3 套模板全部由单测校验字段、类名与无脚本 |
| 源码规模控制 | 单文件原则 ≤ 400 行，硬上限 500 行 | 全仓最大文件 487 行 |

体积能压在 150 KB 左右，核心取舍有三点：界面使用 Preact 11 并关闭 `preact/compat` 兼容层；网页注入脚本 `content.ts` 保持零框架原生 TypeScript；大模型、Azure TTS 和 AnkiConnect 全部用原生 `fetch` 实现，不引入任何第三方 AI 或 TTS SDK。

日常开发可先用 `pnpm typecheck && pnpm lint` 和单文件 `pnpm vitest run` 做快速验证，合并前统一跑齐 `pnpm check`（完整命令清单见 [README.md](../README.md#开发命令)）。

## 请求与编译流水线

WithAnki 没有采用多轮自主 Tool-Calling Agent 循环，而是把任务拆成「大模型负责语言理解、本地代码负责定位与排版」两段：

```mermaid
flowchart LR
  A["网页划选文本<br/>content.ts"] --> B["整句补全与长度钳制<br/>sentence.ts"]
  B --> C["单次 LLM 结构化输出<br/>llm-client.ts"]
  C --> D["JSON 清洗与字段校验<br/>llm-validation.ts"]
  D --> E["确定性区间编译<br/>compiler.ts"]
  E -- "定位失败或 JSON 异常<br/>(最多 1 次)" --> C
  E -- "校验通过" --> F["预览 / 异步查重与 IPA"]
  F --> G["TTS 生成与批量写入<br/>import-orchestrator.ts"]
  G -- "Anki 正常" --> H["AnkiConnect v6"]
  G -- "Anki 离线或锁表" --> I["离线队列<br/>chrome.storage.local"]
```

### 1. 选区捕获与整句补全

`src/core/sentence.ts` 会先统一常见排版符号（弯引号、全角空白、连字符），再沿着所在块级元素向前后寻找句子边界。断句逻辑会跳过 `Dr.`、`Mr.`、`U.S.`、`e.g.`、`i.e.` 等常见缩写以及小数点数字，避免把完整句子切碎。

超过 600 字符的长段会以用户选区为中心向两侧对称截断，再根据中英文字符构成自动判断进入 `en_study` 还是 `zh_to_en`。

### 2. 低 Token 结构化调用与单次修复

`src/core/llm-client.ts` 与 `src/core/llm-providers.ts` 统一封装了 OpenAI 兼容、Anthropic 和 Gemini 三套协议：

- **提示词精简**：英文 System Prompt 估算在 200 tokens 以内。对 `json_object` 和 Anthropic 模式，提示词里附带一条约 200 字符的紧凑 JSON 示例，替代原本约 1000 字符的原始 JSON Schema，既省下约 200 输入 tokens，也符合 DeepSeek `json_object` 模式的要求。
- **防截断与容错解析**：分析调用的输出上限设为 `max_tokens: 3072`（仅作上限，不增加简短回复的消耗），同时为 Gemini 显式关闭思考预算（`thinkingBudget: 0`）。解析前 `llm-validation.ts` 会先剥离推理模型可能输出的 `<think>...</think>` 思考块，再从代码块或平衡花括号中提取合法 JSON。
- **最多一次定向修复**：首轮返回 JSON 无法解析、字段缺失或片段定位失败时，才触发至多 1 次修复请求。若首轮因 DeepSeek `json_object` 偶发空白回包失败，修复轮会自动省略 `response_format` 且不附带空白 `assistant` 消息。

### 3. 确定性区间编译器

大模型只返回原句中出现的纯文本片段和从 1 开始计数的出现序号（例如 `{ "t": "take", "n": 1 }` 表示第 1 次出现的 `take`），绝不直接生成 HTML、字符下标或 Anki 挖空（Cloze）标记。

`src/core/compiler.ts` 在本地按原文查找准确区间，处理重叠与嵌套后统一执行 HTML 转义，再生成带 `<span class="wa-hl">` 高亮或 `{{c1::...}}` 挖空的字段内容。这样既避免了模型数错下标或拼坏 HTML，也保证了不连续短语（如 `take ... for granted`）能准确高亮。

### 4. 导入编排与音频复用

`src/core/import-orchestrator.ts` 在用户点击导入时运行：

1. 先按句子文本和音色名生成确定性音频文件名 `wa_tts_<hash12>.mp3`，如果配置了 Azure TTS 且 Anki 媒体库里尚未缓存，就请求一次 MP3 并写入媒体库；失败时自动降级，让模板使用原生 `{{tts}}`，不中断制卡。
2. 逐张向 AnkiConnect 提交卡片，通过 `canAddNotesWithErrorDetail` 区分「重复跳过」与「真正写入失败」。
3. 遇到 Anki 未启动或编辑器锁表等可重试错误时，自动转存到 `OfflineQueueStore`（`chrome.storage.local` 串行队列，上限 500 条）并更新扩展角标。

## Anki 卡片模板

3 套固定模板定义在 [src/shared/templates.ts](../src/shared/templates.ts)，字段常量和哈希去重键公式集中在 [src/shared/contracts.ts](../src/shared/contracts.ts)。

| Note Type 名称 | 类型 | 用途 | 唯一去重键（首字段） |
| --- | --- | --- | --- |
| `WithAnki_TSC_v1` | 普通卡 | 英文挖句的生词、熟词僻义与短语识别 | `TargetKey = lemma \| #sha256(句)[0:6]` |
| `WithAnki_GrammarCloze_v1` | Cloze 卡（`isCloze: true`） | 英文句法结构、固定搭配与虚拟语气挖空 | `ClozeKey = cloze \| #sha256(句\|spans)[0:8]` |
| `WithAnki_ZhToEn_v1` | 普通卡 | 正面中文、背面地道英文与语音的主动回忆 | `SourceKey = zh2en \| #sha256(中文\|英文)[0:8]` |

几项关键设计取舍：

- **同句防重、跨句保留熟词僻义**：`TargetKey` 把词元和规范化原句的 6 位哈希拼在一起。同一句话里的同一个词不会重复建卡，但同一个词出现在另一句不同语境里时，可以合法建立一张新卡。
- **同句关联标签**：同一句话拆出的多张卡片会统一打上 `wa::grp::<hash8>` 标签，方便在 Anki 浏览器里按原句检索，首次单句导入多张卡时界面也会提醒开启新卡随机顺序以减少互相提示。
- **零脚本跨端样式**：模板不使用 `<script>`，暗黑模式同时匹配桌面端 `.nightMode` 与移动端 `.night_mode`，背面解析区采用原生 `<details>` 折叠（`<summary>` 点击高度 ≥ 44px，兼顾移动端触控）。已存在同名模板时只核对字段不覆写样式。

## 悬浮窗与安全边界

WithAnki 在 Manifest V3 中划分了三层执行上下文，刻意把网页环境与敏感凭据隔离开。

### 网页内容脚本（`content.ts` + `floating-overlay.ts`）

网页侧使用 Shadow DOM 渲染 26px 划词按钮和 396px 宽的悬浮窗外框（均设置 `:host { all: initial; color-scheme: light dark; }`），隔离宿主页样式。内容脚本只读取无密钥的 `UI_PREFS`（弹窗形态、按钮位置、Alt 触发开关），构建产物中不包含 `SETTINGS`、`SESSION_KEYS`、`apiKey` 或 `localhost` 访问逻辑。

悬浮窗内部通过 `<iframe src="sidepanel.html?floating=1">` 承载真实学习面板。`wxt.config.ts` 将 `web_accessible_resources` 收敛到仅暴露 `sidepanel.html`（仅匹配 `http(s)` 并启用 `use_dynamic_url: true` 防止网页指纹探测）。外框监听的 `postMessage` 关闭事件必须同时满足 `e.source === iframe.contentWindow` 且 `e.origin` 属于允许的扩展源集合，否则一律拒绝。

### 学习界面（`sidepanel/`）

同一套 Preact 界面同时服务于悬浮窗 iframe 和 Chrome 右侧边栏。界面运行在扩展自身源下，直接向大模型接口发起 `fetch`，避免 Chrome MV3 Service Worker 在 30 秒空闲后休眠导致慢请求断流；设置保存时的 `chrome.permissions.request()` 也在点击事件首行同步触发，保证浏览器保留用户手势上下文。

当悬浮窗和侧边栏同时打开，或多个标签页都固定了悬浮窗时，待消费选区会附带 `targetSurface` 和 `tabId`。每个界面只在匹配自身形态和宿主标签页 ID 时消费选区，冷启动时也会守卫已发起的请求不被旧的会话快照覆盖。

### 后台 Service Worker（`background.ts` + `background-rpc.ts` + `routing-guards.ts`）

后台统一代理 AnkiConnect、Azure TTS、Free Dictionary 与离线队列操作，并处理右键菜单、`Alt+A` 快捷键和页面路由。`isTrustedExtensionSender` 只放行来自本扩展侧边栏或扩展源悬浮窗 iframe 的特权 RPC，拦截普通网页和 `localhost` 内容脚本的越权调用。

`isPdfOrRestrictedUrl` 会把 `.pdf`、`/pdf/`（如 arXiv / OpenReview）、浏览器内置页和扩展商店自动路由到 Chrome 侧边栏。在普通网页悬浮窗注入失败时，后台会把待处理选区的目标改写为 `sidepanel` 并点亮角标兜底。

## 目录结构

```text
src/
├── shared/
│   ├── contracts.ts         # 配置类型、消息协议、错误码、字段常量与哈希键公式
│   ├── presets.ts           # 11 家 LLM 服务商预设
│   ├── prompts.ts           # 极简英文 System Prompt、JSON Schema 与紧凑示例
│   ├── templates.ts         # 3 套零 JS Anki 模板定义
│   └── hash.ts              # 轻量纯 TS SHA-256 实现
├── core/
│   ├── sentence.ts          # 句界补全、缩写豁免、600 字截断与中英文检测
│   ├── compiler.ts          # 确定性区间定位、HTML 转义与 3 类卡片编译
│   ├── llm-client.ts        # 单次结构化分析、单次定向修复与追问上限控制
│   ├── llm-providers.ts     # OpenAI 兼容 / Anthropic / Gemini 协议适配
│   ├── llm-validation.ts    # <think> 与代码块清洗、平衡 JSON 提取与字段校验
│   ├── anki-client.ts       # AnkiConnect v6 客户端（已规避 Worker fetch 绑定问题）
│   ├── tts-client.ts        # Azure Neural TTS F0 REST 客户端
│   ├── dict-client.ts       # Free Dictionary 异步 IPA 查询（1500 ms 超时）
│   ├── queue-store.ts       # chrome.storage.local 串行离线队列
│   ├── import-orchestrator.ts # 音频复用、批量写入与失败转离线编排
│   ├── settings-store.ts    # 持久化/高敏内存分仓存储 + 无密钥 UI_PREFS 镜像
│   ├── diagnostics.ts       # 预脱敏环形诊断日志（最近 50 条）
│   ├── floating-layout.ts   # 悬浮按钮避让坐标与悬浮窗视口钳制算法
│   ├── floating-overlay.ts  # Shadow DOM 可拖动/可固定悬浮窗控制器
│   ├── routing-guards.ts    # 扩展源 RPC 校验与 PDF/受限页识别
│   └── background-rpc.ts    # 后台特权 RPC 与角标状态更新
└── entrypoints/
    ├── content.ts           # 网页划词捕获、选区上方触发胶囊与悬浮窗宿主
    ├── background.ts        # MV3 生命周期、快捷键、右键菜单与消息路由
    └── sidepanel/           # Preact 学习界面（App、StudyPanel、ZhToEnPanel 等）
tests/                       # Vitest 单元测试与 happy-dom UI 集成测试（13 文件 / 60 用例）
scripts/check-bundle-size.mjs # 250 KB 包体、零 WASM、零 Source Map 与图标门禁
```

早期立项调研和已归档的规格书保留在 [前期技术调研报告](research/2026-12-17-browser-llm-anki-english-tool.md) 与 [MVP 规格书（已归档）](archive/2026-12-17-withanki-mvp-spec.md)，供追溯架构演进背景。
