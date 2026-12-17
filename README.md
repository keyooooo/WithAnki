# WithAnki

轻量、低 Token 消耗的 Chrome MV3 英语学习扩展：在网页选中英文长难句学习生词与语法，或选中中文表达转为地道 Native English，一键生成零 JS 跨端模板导入 Anki。

## 核心特性

- **极小体积**：WXT + Preact（剔除 `preact/compat`）+ 零框架 Content Script + 零重型 AI/TTS SDK，正式构建总产物仅约 **123 KB**（硬门禁 ≤ 250 KB、0 `.wasm`、0 `.map`）。
- **低 Token、低幻觉流水线**：采用「单次 Structured Output（关 Thinking、极简英文指令）+ 确定性区间编译器 + 异常路径至多 1 次自纠」，严禁 LLM 裸写 HTML / 字符下标 / Cloze 括号；常规短句约 450–650 入 / 200–350 出 tokens，默认不跑多轮 Agent，按需追问最多保留 3 轮（`max_tokens: 300`）。
- **双向模式自动切换**：
  - **英文挖句（`en_study`）**：自动向前后补齐完整英语句（避开 `Dr.`/`U.S.`/`e.g.`/`3.14` 误断句），提取生词/不连续搭配 + 句法骨架 + 可选 1 条语法 Cloze 挖空，支持后置异步 Anki 查重与单词 IPA 音标补齐。
  - **中译地道英文（`zh_to_en`）**：选中中文句子自动生成自然 Native English + 可选替换语域（`casual`/`neutral`/`formal`）+ 母语表达解析，生成「正面中文 → 背面地道英文 + 英文发音」主动回忆卡，还可选配将句中地道短语拆成同句共享语音的原子生词卡。
- **3 套固定版本化零 JS Anki 模板**：
  - `WithAnki_TSC_v1`：生词 / 熟词僻义 / 不连续短语识别卡（`TargetKey = lemma | #hash6` 同句防重、跨句支持熟词僻义）。
  - `WithAnki_GrammarCloze_v1`：独立 Cloze 模板（`isCloze: true`），专攻倒装/虚拟语气/固定搭配。
  - `WithAnki_ZhToEn_v1`：中译地道英文主动回忆卡。
  - 全套模板零 `<script>`、双类名暗黑模式（`.nightMode` + `.night_mode`）、背面 `<details>` 折叠解析（`<summary>` 点击高度 ≥ 44px）。
- **整句准确发音（双层 TTS）**：
  - 主力推荐 **Azure Neural TTS F0 免费 REST API**（每月 50 万字符免费、零 SDK 体积、同句多卡共享 1 份 MP3、桌面与移动端发音完全一致）；
  - 未配置 Azure Key 或断网时自动降级到 Anki 模板原生 `{{tts en_US}}`。
- **主流大模型 API 预设全覆盖**：内置 OpenAI、DeepSeek、Anthropic Claude、Google Gemini、OpenRouter、SiliconFlow（硅基流动）、通义千问 DashScope、智谱 GLM、Moonshot Kimi、本地 Ollama 与自定义 OpenAI 兼容中转（BYOK，支持仅存内存高敏模式）。
- **离线容错**：桌面端 Anki 未运行时自动转入 `chrome.storage.local` 离线待同步队列，打开 Anki 后一键补推并统一补全音频。

## 快速开始

### 1. 构建与加载到 Chrome / Edge

需要 Node.js ≥ 22 与 pnpm 10+：

```bash
pnpm install
pnpm check   # 运行 typecheck + biome lint + vitest + wxt build + 250KB 体积门禁
```

1. 打开 `chrome://extensions/` 并开启右上角 **开发者模式**；
2. 点击 **加载已解压的扩展程序**，选择 `.output/chrome-mv3` 目录。

### 2. 配置 AnkiConnect（一次性）

1. 在桌面端 Anki 中安装插件 **AnkiConnect**（插件代码：`2055492159`）并重启 Anki；
2. 打开 WithAnki 侧边栏 → **设置** → 点击 **授权并测试 AnkiConnect（自动建模板）**；
3. 在 Anki 弹出的授权窗口点击允许，扩展会自动创建 3 套固定零 JS 模板（不会覆盖你后续自定义的模板 CSS）。

### 3. 配置大模型与 TTS

- **LLM API**：在设置中选择任意预设填入 API Key 即可；若使用本地 **Ollama**，启动前请放行本扩展 Origin（设置页提供一键复制命令）：
  ```bash
  OLLAMA_ORIGINS="chrome-extension://<你的扩展ID>" ollama serve
  ```
- **TTS 语音**：
  - 推荐申请免费的 **Azure AI Speech F0**（50 万字符/月免费）填入 Region 与 Key，整句上下文异读词（如 `read` / `live` / `record`）发音最准且全端一致；
  - **Linux 桌面端特别提醒**：Anki 官方在 Linux 桌面端默认不带内置 `{{tts}}` 语音。若不想配置 Azure 且需在 Linux 桌面听发音，请在 Anki 安装官方手册推荐的 TTS 插件（代码 `391644525`）。

### 4. 日常使用

- **普通网页 / iframe（默认页内悬浮窗，不挤压网页）**：
  - 鼠标选中英文或中文句子，默认在**选区上方**弹出小巧的 `Anki` 浮条（主动避开 Read Frog 等插件的底部划词栏），点击或按 `Alt+A` 弹出可拖动、可固定（`📌`）的页内悬浮窗；
  - 固定悬浮窗后，再次划选新句子会在原窗口内无缝刷新，无需反复开关；点击标题栏 `◫` 可随时切到右侧边栏；
  - 可在 **设置** 中切换「页内悬浮窗口 / 右侧边栏」、调整悬浮按钮位置（选区上方 / 下方 / 隐藏）或开启「仅按住 `Alt` 划词显示」零打扰模式；
- **Chrome 内置 PDF 阅读器**：选中文本后右键选择 **「用 WithAnki 学习选中内容」**（自动在侧边栏打开）；
- **手动输入**：直接点击浏览器工具栏扩展图标打开侧边栏，粘贴任意英文或中文句子分析。

## 常用开发命令

```bash
pnpm dev         # 开发模式（热重载）
pnpm typecheck   # TypeScript 严格类型检查
pnpm lint        # Biome 静态检查与格式校验
pnpm test        # Vitest 全部单测与 UI 集成测试
pnpm build       # 构建生产版 Chrome MV3 扩展 (.output/chrome-mv3)
pnpm check:size  # 校验总产物 <= 250 KB、0 .wasm、0 .map 与必含图标
pnpm check       # 全量门禁（以上全部按序执行）
```

## 文档与架构

- 深度调研报告：[docs/research/2026-12-17-browser-llm-anki-english-tool.md](docs/research/2026-12-17-browser-llm-anki-english-tool.md)
- 开发者约束与架构契约：[AGENTS.md](AGENTS.md)

## License

[MIT](LICENSE)
