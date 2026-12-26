# WithAnki 使用与配置指南

这份指南覆盖安装升级、桌面端 Anki 连接、卡片模板体系选择、11 家大模型服务商配置、双层语音方案、日常学习操作，以及实际使用中容易遇到的环境问题排查。

## 安装与升级

### 首次安装

本地构建需要 Node.js 22 及以上版本和 pnpm 10+。克隆仓库后执行：

```bash
pnpm install
pnpm check
```

构建产物会生成在 `.output/chrome-mv3` 目录。接着在 Chrome 或 Edge 中：

1. 打开 `chrome://extensions/`，开启右上角的 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选中 `.output/chrome-mv3`。
3. 如需打包成 `.zip` 归档，可运行 `pnpm zip`。

如果你在 WSL 里构建代码、在 Windows Chrome 里加载扩展，把 `.output/chrome-mv3` 同步到 Windows 本地目录（例如 `D:\Dev\WithAnki\chrome-mv3`）再加载，比直接读取 WSL 映射路径更快、更稳。

### 拉取更新后升级

代码更新并重新运行 `pnpm build` 后：

1. 在 `chrome://extensions/` 中点击 WithAnki 卡片右下角的 **刷新** 按钮。
2. 刷新之前已经打开的网页标签页，让新版内容脚本生效。

已保存的大模型配置、牌组名称和离线队列存放在 Chrome 扩展存储中，刷新扩展不会丢失这些数据（开启了仅存内存的「高敏模式」时，API Key 除外）。

## 连接桌面端 Anki

WithAnki 通过桌面端 Anki 的本地插件 **AnkiConnect** 写入卡片和音频文件，写入时需要桌面端 Anki 保持运行状态。

1. 在桌面端 Anki 打开 **工具 → 插件 → 获取插件**，输入代码 `2055492159` 安装 **AnkiConnect**，完成后重启 Anki。
2. 打开 WithAnki 面板进入 **设置**，确认 **AnkiConnect 地址** 为本机默认的 `http://127.0.0.1:8765`。如果你在 AnkiConnect 配置里设过 `apiKey`，一并填到 **AnkiConnect API Key**。
3. 在 **默认目标牌组（Deck）** 填写想写入的牌组名，例如 `WithAnki::English`（不存在的子牌组会在导入时自动创建）。
4. 点击 **授权并测试 AnkiConnect（自动建模板）**，并在桌面端 Anki 弹出的提示窗口中选择允许。

首次测试通过时，扩展会自动创建 4 套固定模板：

- `WithAnki_SpeakChunk_v2`（默认启用，口语语块双轨模板，含 Card 1 听句跟读与 Card 2 场景开口）
- `WithAnki_TSC_v1`（经典生词识别）
- `WithAnki_GrammarCloze_v1`（经典语法挖空 Cloze）
- `WithAnki_ZhToEn_v1`（经典中译英）

如果 Anki 里已经存在同名模板，扩展只会核对必需字段是否齐全，不会覆盖你手动调整过的模板样式。你可以在设置页的 **卡片模板体系** 中随时在「口语语块双轨」与「经典三模板」之间切换。

## 配置大模型接口

WithAnki 采用自带 API Key 的方式，从扩展界面直接向你选择的服务商发请求，不经过第三方中转服务器。在 **设置** 中切换服务商预设时，Base URL、默认模型和结构化输出模式会自动填好，你也可以按实际接口修改模型名或地址。

表中的「结构化模式」由预设自动选定，用来要求模型返回固定 JSON 格式，日常无需手动调整。

| 服务商预设 | 默认 API Base URL | 默认模型 | 结构化模式 | 是否需 API Key |
| --- | --- | --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` | `json_schema` | 是 |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | `json_object` | 是 |
| Anthropic Claude | `https://api.anthropic.com/v1` | `claude-haiku-5-5` | `anthropic_json` | 是 |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` | `gemini-3.5-flash-lite` | `gemini_schema` | 是 |
| OpenRouter | `https://openrouter.ai/api/v1` | `openai/gpt-4o-mini` | `json_object` | 是 |
| SiliconFlow（硅基流动） | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V3` | `json_object` | 是 |
| Qwen DashScope（通义千问） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` | `json_object` | 是 |
| Zhipu GLM（智谱） | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` | `json_object` | 是 |
| Moonshot Kimi | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` | `json_object` | 是 |
| Ollama（本地） | `http://localhost:11434/v1` | `qwen2.5:7b` | `json_object` | 否 |
| Custom OpenAI-Compatible | `https://api.openai.com/v1` | `gpt-4o-mini` | `json_object` | 是 |

修改设置项后，顶部会出现「未保存」标记。确认后点击 **保存并申请权限**，浏览器会弹出对应 HTTPS 域名的访问授权确认框，点击允许即可；配置变更会实时同步到当前打开的悬浮窗与右侧边栏。

### 模型与隐私说明

- **DeepSeek 模型选择**：日常高频查句推荐 `deepseek-chat`，响应快、输出简洁。如果改用带思考过程的模型，扩展已将输出上限设为 3072 tokens 并对 `json_object` 偶发空回包自动重试一次；若仍提示思考过程耗尽长度，切回 `deepseek-chat` 即可。
- **本地 Ollama 跨域放行**：Ollama 默认会拒绝浏览器扩展的跨域请求（Origin 检查）并返回 HTTP 403。选中 Ollama 预设后，复制设置页提供的命令并在终端启动即可：
  ```bash
  OLLAMA_ORIGINS="chrome-extension://<你的扩展 ID>" ollama serve
  ```
- **高敏模式（仅存内存）**：勾选设置页中的「高敏模式」后，大模型 API Key、Azure Speech Key 和 AnkiConnect API Key 只保存在 `chrome.storage.session` 内存中，关闭或重启浏览器后会自动清空。

## 配置整句发音

WithAnki 使用两层语音合成（TTS）方案，确保复习时能听到整句英文朗读，同时尽量减少配置门槛。

### 方案一：Azure 神经语音 TTS（免费层 F0，推荐）

Azure AI Speech 的免费层（F0）提供每月 50 万字符的神经语音额度，足够个人日常英语学习使用。在设置页填入 **Azure Speech TTS 区域**（如 `eastus`、`japaneast`）、**Azure Speech Key**，并从内置的 5 种英文神经语音里任选一种即可：

- 美式：`en-US-AvaMultilingualNeural`、`en-US-AndrewNeural`、`en-US-JennyNeural`
- 英式：`en-GB-SoniaNeural`、`en-GB-RyanNeural`

导入卡片时，扩展直接调用 Azure REST 接口生成 MP3，并通过 AnkiConnect 存到 Anki 的媒体目录，文件名按句子和音色哈希生成（格式为 `wa_tts_<12 位哈希>.mp3`）。同一句话拆出的多张卡片共用一份音频；在口语双轨模式下，原句音频（`AudioContext`）与更短的口语句音频（`AudioSpoken`）各自按文本哈希去重缓存，两句相同时直接复用同一份文件。

音频写入媒体库后，同步到手机端也能离线播放。相比单字词典发音，整句神经语音能准确读出 `read`、`live`、`record` 这类依赖上下文的异读词。

### 方案二：Anki 原生 `{{tts}}` 回退

如果不填 Azure Key，或导入时 Azure 暂时不可用，卡片不会因此导入失败，而是自动回退到模板内置的 Anki 原生语音指令（`{{tts en_US voices=Apple_Samantha,Microsoft_Zira:...}}`）。

Linux 桌面端 Anki 默认没有内置 `{{tts}}` 语音引擎。如果你在 Linux 上复习卡片又不想配置 Azure，可以在桌面端 Anki 安装官方手册推荐的语音插件（代码 `391644525`）。

## 日常学习流程

### 英文挖句

在英文网页里划选一个生词、短语或整句后触发 WithAnki，扩展会以选区为锚点向前后补齐完整句子。断句逻辑会自动跳过 `Dr.`、`U.S.`、`e.g.`、`3.14` 等常见缩写和小数点；超过 600 字符时，会以选区为中心对称截断以控制 Token 消耗。在面板输入框内按 `Ctrl+Enter`（macOS 为 `Cmd+Enter`）即可快速发起分析。

在默认的 **口语语块双轨模式** 下，解析完成后界面会展示：

- 原句（较长时默认折叠为两行，点击可展开，右侧提供一键复制按钮）、整句中文意译和一句语境点拨；
- 1 到 4 条口语语块卡片，展示语境直觉义、连读/重音提示和一句日常口语例句（支持直接修改释义文字，以及批量「全选 / 清空」；场景标签在底部卡片预览中查看）；
- 每条语块右侧的 **✓ 含开口卡 / + 开口卡** 开关：开启后会同时生成 Card 2 场景开口卡（正面给中文情景提示和折叠的词形脚手架，背面出地道英文与发音），关闭则只生成 Card 1 听句认词卡；
- 底部可折叠的 **卡片预览**（同时包含 Card 1 / Card 2 时可一键切换查看正反面）与「导入 Anki」按钮。

如果你在设置页把模板体系切到 **经典三模板**，英文挖句会改为生成 1 到 5 条生词识别卡（`WithAnki_TSC_v1`）和可选的 1 条语法挖空卡（`WithAnki_GrammarCloze_v1`）。

解析结果显示出来的同时，后台还会顺带做两件事，不影响你先看内容：一是查询桌面端 Anki，若对应语块或词元已在同句或他句里建过卡，就自动取消默认勾选以减少重复；二是调用免费词典（`api.dictionaryapi.dev`）补全国际音标（IPA），这项可在设置里关闭。

如果对某个用法还有疑问，可以在解析卡片下方直接追问。追问会附带当前句子和解析摘要，最多保留最近 3 轮对话，单次回复限制在 300 tokens 内。

### 中译地道英文

选中一段中文表达，或切换到「中译英文」标签手动粘贴中文，WithAnki 会返回自然的口语英文、场景与语域标记（口语 `casual`、自然 `neutral`、正式 `formal`）、连读提示、一句可选替换说法，以及母语使用习惯解析。

- 觉得替换说法更合适时，点击 **切换替换表达** 即可互换主句，也可以在输入框里直接微调英文或一键复制。
- 在默认口语双轨模式下，主卡生成 **场景开口主卡**（`WithAnki_SpeakChunk_v2` 的 Card 2，正面中文提示 + 折叠开口脚手架，背面地道英文与整句发音）；如需顺带练听读，勾选 **同时生成 Card 1 听句认词卡** 即可。
- 句中有值得单独记忆的地道语块时，可以在下方额外勾选短语项，导入时会一起生成共享同句发音的独立语块卡。切回经典模板体系时，主卡使用 `WithAnki_ZhToEn_v1`。

### 悬浮窗、侧边栏与防重叠设置

在网页上划词时，扩展默认采用「选区上方小胶囊 + 页内悬浮窗」的交互方式：

- **避开底部划词插件**：`Anki` 按钮高度为 26px，默认放在选区正上方，避开 Read Frog 等固定在选区下方的工具条；选区紧贴浏览器顶部时，会自动让位到选区右侧或下方偏远位置。
- **拖动、复位与固定**：按住悬浮窗顶部标题栏可以自由拖动，浏览器窗口缩放时会自动保持在可视区域内并自适应高度；双击标题栏可复位到默认右侧停靠位。点亮标题栏的「固定窗口」图标后，点击页面其他区域不会关闭窗口，继续划选新句子会自动刷新当前面板。
- **切回侧边栏与关闭**：点击标题栏的「切换到右侧边栏」图标，可以随时切到 Chrome 右侧边栏，正在分析的句子和卡片状态会自动衔接过去；未固定时点击窗口外部或按 `Esc` 即可关闭（若当前正打开设置或队列抽屉，按 `Esc` 会先关闭抽屉）。
- **自定义触发习惯**：在设置页可以把弹窗形态改回「浏览器右侧边栏」，把划词按钮改为「选区下方」或「隐藏（仅用 `Alt+A` / 右键）」，或者勾选 **仅按住 `Alt` 键划词时显示按钮**。
- **PDF 与特殊页面**：Chrome 内置 PDF 阅读器、arXiv / OpenReview 的 `/pdf/` 页面、本地 `file://` 页面以及浏览器扩展商店不支持注入网页悬浮窗。选中文本后通过右键菜单 **「用 WithAnki 学习选中内容」** 会直接把选区带入右侧边栏；按 `Alt+A` 则直接打开右侧边栏，方便手动粘贴。

### 离线待同步队列

如果点击「导入 Anki」时桌面端 Anki 没有打开，或正停留在编辑窗口导致写入受阻，未成功写入的卡片会自动存入本地离线队列（上限 500 条），工具栏图标上会显示橙色待同步数字角标。

之后启动桌面端 Anki，在 WithAnki 顶部打开 **队列** 视图，点击 **一键同步全部到 Anki**，扩展会自动重新尝试补全音频并写入 Anki；已经存在的重复卡会自动跳过。

## 常见问题排查

### 提示 `[ANKI_UNREACHABLE]` 无法连接 AnkiConnect

按下面顺序核对：

1. 确认桌面端 Anki 已打开，且在浏览器地址栏访问 `http://127.0.0.1:8765` 能看到 `{"apiVersion": "AnkiConnect v.6"}`。
2. 在 Chrome 打开 `chrome://extensions/` → 进入 WithAnki **详情** → **网站设置**，确认 **本地网络** 权限为「允许」（部分新版 Chrome 会默认拦截扩展访问 `127.0.0.1`）。
3. 核对设置页的 AnkiConnect 地址和端口是否与 AnkiConnect 配置一致（默认 `http://127.0.0.1:8765`）。

### 本地 Ollama 返回 HTTP 403（`LLM_ORIGIN_FORBIDDEN`）

请按上文 [模型与隐私说明](#模型与隐私说明) 中的步骤，使用带 `OLLAMA_ORIGINS` 环境变量的命令重启 Ollama（错误提示框里也可以直接一键复制该命令）。

### 提示 `[LLM_SCHEMA_INVALID]` 或 JSON 解析失败

错误提示栏会直接附带 `finish_reason`（停止原因）或原始截断信息：

- 如果看到 `reasoning_only` 或 `finish_reason=length`，说明所选推理模型的思考内容占用了全部输出长度，建议重试一次，或在设置里改用非推理模型（例如 DeepSeek 的 `deepseek-chat`、OpenAI 的 `gpt-4o-mini`）。
- 如果看到 `empty content`，通常是部分接口在 `json_object` 模式下偶发空白回包，点击 **重试** 即可。

### 悬浮窗里点保存提示「部分域名权限未授予」

部分 Chrome 版本在网页内嵌的悬浮窗中点击保存时，可能不会弹出可选主机权限的确认框。点击悬浮窗顶部「切换到右侧边栏」图标切到浏览器右侧边栏，再在设置页点一次 **保存并申请权限** 即可完成授权。

### 导出脱敏诊断信息

排查疑难问题时，可以在设置页底部点击 **复制脱敏诊断**。导出的 JSON 包含最近 50 条调用耗时、Token 用量和错误码，所有 API Key、Azure Key、AnkiConnect Key 以及请求头中的鉴权令牌在记录和导出前都已自动替换为脱敏占位符，可以直接用于提交 Issue。
