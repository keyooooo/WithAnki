# 浏览器划句 → LLM 英语学习（生词 + 语法）→ Anki 自动制卡工具深度调研

- 日期：2026-12-17
- 调研档位：`deep`（3 路正交并行取证 + 1 轮关键缺口交叉核验）
- 时效窗口：2025–2026 一手文档、源码、Release 与官方定价为主（经典记忆原则与早期资料均标明原年份）
- 关联上下文：`/home/qiezige/projects/WithAnki`（全新空项目）；目标为**个人自用 / 开源**浏览器扩展，在阅读英文网页时选中句子，经大模型学习其中生词与语法并自动导入合适模板的 Anki 卡片；导入路径待定。

---

## 顶层结论

**建议从零基于 `WXT + TypeScript` 开发轻量 MV3 浏览器扩展，采用「浏览器侧 Side Panel 调用 LLM 即时拆解与人机选词 → AnkiConnect 主通道静默入库 + 本地 `anki-apkg-export`（MIT）离线批量导出兜底」的双轨架构。** 卡片设计上不要让大模型每次“动态生成新模板”，而是固化并版本化 **2 套零 JS 模板**（`WithAnki_TSC_v1` 生词/搭配主力卡 + `WithAnki_GrammarCloze_v1` 语法挖空卡），把详尽语法讲义留在制卡前阅读面板和卡背 `<details>` 折叠块内，确保长期 FSRS 复习不崩盘。按每天挖 20 句估算，选用 BYOK 主流廉价模型（如 Claude Haiku 5.5 或 DeepSeek Flash）+ Azure Neural TTS F0 免费档，**总月成本可压在约 \$0.24–\$0.35（¥2–¥3）以内**。

---

## 非显而易见的发现

- **开源生态存在明显「中间断层」，从零造轻轮子远比 Fork 省事**：高星 AI 阅读扩展（如 [Read Frog](https://github.com/mengxi-ream/read-frog)，10.7k★、`GPL-3.0`，2026-12 仍在迭代）走的是自建封闭生词本路线，截至 2026-12-15 仍无原生 AnkiConnect 导出（Issue `#2753` open）；高星 Anki 挖矿工具（[Yomitan](https://github.com/yomidevs/yomitan) `GPL-3.0`、[asbplayer](https://github.com/asbplayer/asbplayer) `AGPL-3.0`、[ODH](https://github.com/ninja33/ODH) / [Saladict](https://github.com/crimx/ext-saladict)）专注离线/爬虫词典而不做 LLM 整句句法剖析；零星 LLM→Anki 扩展（如 [AnkiLingoFlash](https://github.com/pictoune/AnkiLingoFlash)）大多停更且停留在“划单词 → AI 编假例句”，甚至存在 `package.json`（GPL-3.0）与仓库主页（MIT）许可证冲突。
- **AnkiConnect 已在 2026-11/12 推出全新 `API v1`，且 macOS App Nap 与手改 CORS 两大老坑已有官方解法**：[FooSoft/anki-connect](https://github.com/FooSoft/anki-connect)（`26.12.7.0`，2026-12-08）在 README 明确建议新集成使用 `/api/v1`（JSON-RPC 2.0、94 个方法、异步 `operations.get` 句柄），同时保留根路径 Legacy v6；新版已**自动抑制 macOS App Nap**，且支持通过 `access.requestPermission`（Legacy 为 `requestPermission`）弹窗一键授权扩展 Origin，无需用户手改 JSON（但需兼容尚未升级到 26.11+ 插件的老用户）。
- **扩展框架 `Plasmo` 是典型“高 Star 停更陷阱”，`anki-apkg-export` 反而是“低预期复活”**：截至 2026-12-17，[PlasmoHQ/plasmo](https://github.com/PlasmoHQ/plasmo)（13.3k★）默认分支自 **2025-05-17** 起已停更约 19 个月；而 [wxt-dev/wxt](https://github.com/wxt-dev/wxt)（10.8k★，最新提交 2026-12-15）与 [crxjs](https://github.com/crxjs/chrome-extension-tools)（最新提交 2026-12-03）均已兼容 Vite 6/7/8。同时原 `ewnd9/anki-apkg-export` 已迁至 [repeat-space/anki-apkg-export](https://github.com/repeat-space/anki-apkg-export) 并发布 **`v5.0.0`（MIT，2026-10/12 活跃）**，内置确定性 SHA-1 `deckId`/`modelId` 且 CI 直接用 `anki==26.09.3` 实测导入；反观 [krmanik/genanki-js](https://github.com/krmanik/genanki-js) 为 **`AGPL-3.0-or-later`**，MIT 开源项目引入会触发强传染。
- **「自动生成合适模板」绝不是每条句子动态建 Note Type，且常规卡与 Cloze 卡无法混在同一个 Note Type 中**：[Anki Card Generation 手册](https://docs.ankiweb.net/manual/templates/generation)规定常规模板不解析 `{{c1::...}}`、Cloze 模板无挖空会报错；动态建 Note Type 会导致模板列表爆炸与跨端样式失控。同时 FSRS 虽消除了 SM-2 的永久性 Ease Hell，但把 3 个生词 + 1 个语法硬塞在一张卡里会使联合回忆概率指数级下跌（如单项 90% → 4 项仅 65.6%），迅速触发高 Difficulty 与 Leech 暂停（[Anki Leeches 手册](https://docs.ankiweb.net/manual/leeches)）。
- **严禁让大模型直接输出字符偏移量、HTML 标签或 `{{c1::...}}` 文本**：LLM 计算字符下标经常偏 1–2 位，遇到不连续搭配（如 `take ... for granted`）极易标错，且句中或 hint 中的 `::` / `}}` 会直接破坏 Anki Cloze 解析器。正确架构是让 LLM 严格输出**纯文本表面片段数组**（`surface_spans` + 出现序号），由前端确定性代码校验并预编译为安全 HTML / Cloze。
- **TTS 暗雷集中爆发在 2026–2027 交界期**：`edge-tts` 因微软动态加密令牌 `Sec-MS-GEC` 持续反爬频发 `403`；Forvo API 明文禁止本地缓存且链接 2 小时过期，违背 Anki 离线媒体机制；OpenAI 旧端点 `tts-1` / `gpt-4o-mini-tts` 已标弃用并于 2027 上半年陆续下线；而 **Azure AI Speech Neural TTS F0 免费档（50 万字符/月）**仅需 16% 额度就能覆盖每天 20 句需求，配合模板层 `{{tts en_US:SentencePlain}}` 兜底最稳妥。

---

## 核心对比与一手证据

### 1. Anki 导入机制全景对比

| 对比维度 | 方案 A：AnkiConnect 本地 HTTP（推荐主通道） | 方案 B：浏览器本地生成 `.apkg`（推荐兜底） | 方案 C：原生 CSV/TSV 文本导入 | 方案 D：AnkiWeb / 自建同步服 / 移动端 API | 依据与出处 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **自动建/改 Note Type 模板与 CSS** | **完全支持**（`createModel` / `updateModelTemplates` / `updateModelStyling` / v1 `noteTypes.*`） | **支持**（将模型模板与 CSS 打包进 SQLite） | **不支持**（`#notetype:` 仅能指向已有模板） | 无官方 API / iOS URL Scheme 不支持建模板 | [AnkiConnect API_V1](https://github.com/FooSoft/anki-connect/blob/master/API_V1.md)（2026-12）；[Anki Text Files](https://docs.ankiweb.net/manual/importing/text-files) |
| **音频/图片媒体打包** | **完全支持**（`storeMediaFile` / 内联 Base64 或 URL） | **支持**（随 ZIP 打包，导入即进 `collection.media`） | **不支持直接打包**（须手工拷入媒体根目录） | 严重受限或跨设备不可达 | [AnkiConnect API_LEGACY](https://github.com/FooSoft/anki-connect/blob/master/API_LEGACY.md)；[Packaged Decks](https://docs.ankiweb.net/manual/importing/packaged-decks) |
| **查重与更新机制** | 原生 `canAddNotesWithErrorDetail` / v1 `notes.validate` 静默预检；查重不触发下载 | 按 `guid` 判定；Anki 23.10+ 支持 Merge Note Type（需稳定字段/模板 ID，合并会触发 Full Sync） | 需人工维护 `#guid column:`，冲突处理弱 | AnkiWeb 非官方抓包有封号/损库风险 | [Anki Packaged Decks](https://docs.ankiweb.net/manual/importing/packaged-decks)；[Anki Sync Server](https://docs.ankiweb.net/manual/sync-server) |
| **脱离桌面端能力** | **需桌面端运行**（未开时可在扩展 IndexedDB 暂存待同步队列） | **可离线生成并攒批导出**，但仍需后续在桌面/手机端手动点导入 | 需手动导入 | 官方自建同步服无制卡 REST API；AnkiMobile/AnkiDroid 接口仅限本机 IPC | [AnkiMobile URL Schemes](https://docs.ankiweb.net/ankimobile/url-schemes)；[AnkiDroid](https://github.com/ankidroid/Anki-Android)（2026-10） |
| **工程代价与风险** | 极轻量（零 WASM）；须在扩展后台/Side Panel 发起请求避开网页 LNA；注意编辑器写锁 | 需引入 `sql.js` WASM（MV3 须开 `'wasm-unsafe-eval'`）；选用 MIT 协议的 `anki-apkg-export` v5 | 零依赖，仅适合做纯文本备份 | 不可靠或不可达，不建议作为桌面浏览器主链路 | [anki-apkg-export](https://github.com/repeat-space/anki-apkg-export)（2026-12）；[Chrome LNA](https://developer.chrome.com/blog/local-network-access)（2025-09） |

### 2. MV3 扩展框架与现有开源生态拆解

#### (1) MV3 扩展框架活跃度实测（2026-12-17）

| 框架 | 仓库 | Stars | 最新提交 / Release | Vite 支持 | 选型结论 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **WXT** | [wxt-dev/wxt](https://github.com/wxt-dev/wxt) | 10,861 | 提交 `2026-12-15` / `v0.21.5` (`2026-10-26`) | Vite 6 / 7 / 8，Node ≥ 22 | **首选**：Shadow DOM 浮层、跨浏览器 MV3、HMR 体验最佳（Read Frog 同款） |
| **CRXJS** | [crxjs/chrome-extension-tools](https://github.com/crxjs/chrome-extension-tools) | 4,189 | 提交 `2026-12-03` / `v2.7.0`（主干 `3.0.0`） | Vite 3–8 | **次选**：偏向极简纯 Vite 配置时可选 |
| **Plasmo** | [PlasmoHQ/plasmo](https://github.com/PlasmoHQ/plasmo) | 13,362 | 提交 **`2025-05-17`** / `v0.90.5` | 较旧构建栈 | **避坑**：默认分支停更约 19 个月，切勿被历史高 Star 误导 |

#### (2) 代表性开源项目与两种执行路线对比

| 项目 / 路线 | 仓库与许可 | 实时状态（2026-12） | 核心机制亮点（值得借鉴） | 致命局限 / 为何不直接 Fork |
| :--- | :--- | :--- | :--- | :--- |
| **Read Frog** | [mengxi-ream/read-frog](https://github.com/mengxi-ream/read-frog)<br>`GPL-3.0` | ★10,732｜提交 `2026-12-17`｜WXT + AI SDK | 划词浮层、难词自动标注、多模型 Provider 抽象 | 自建封闭生词本，**至今无 AnkiConnect 导出**（Issue `#2753`）；GPL-3.0 且体量庞大 |
| **Yomitan** | [yomidevs/yomitan](https://github.com/yomidevs/yomitan)<br>`GPL-3.0` | ★3,000｜提交 `2026-12-15` | 离线词典查词 + Handlebars 字段映射模板 + 卡片去重/状态回显 | 专注零幻觉离线单词查词，不支持 LLM 长难句语法拆解；英语配置门槛高 |
| **asbplayer** | [asbplayer/asbplayer](https://github.com/asbplayer/asbplayer)<br>`AGPL-3.0` | ★1,565｜提交 `2026-12-17` | 流媒体字幕注入、媒体切片、**字段隔离与 Update Last Card** | 强绑视频字幕流；AGPL-3.0 强传染 |
| **ODH / Saladict** | [ninja33/ODH](https://github.com/ninja33/ODH) / [crimx/ext-saladict](https://github.com/crimx/ext-saladict)<br>`MIT` | 均已在 2025–2026 迁至 MV3 并恢复提交 | ODH 最新 `cutSentence` 扩句、PDF.js 文本提取与 `DOMPurify` 清洗 | 深陷爬虫词典维护泥潭（Saladict 755 Open Issues），无 LLM 语境语法解析 |
| **AnkiLingoFlash** | [pictoune/AnkiLingoFlash](https://github.com/pictoune/AnkiLingoFlash)<br>**MIT / GPL 冲突** | ★36｜停更于 `2025-06-08` | 极简划词 → LLM → AnkiConnect 链路原型 | 无 TS/单测、已停更；本质是“划单词 → AI 编假例句”，非真实语境句子挖矿 |
| **VocabSieve** | [FreeLanguageTools/vocabsieve](https://github.com/FreeLanguageTools/vocabsieve)<br>`GPL-3.0` | ★559｜提交 `2025-08-15` | 跨电子书/剪贴板的本地离线挖句伴侣 | Qt 桌面端打断网页阅读流；无原生 LLM 语法拆解；外源音频易失效 |
| **Anki 端 AI 插件**（Smart Notes / AnkiBrain / HyperTTS） | [Smart Notes](https://github.com/piazzatron/anki-smart-notes) (`GPL-3.0` 托管付费) / [AnkiBrain](https://github.com/RosettaTechnologies/AnkiBrain) (无开源协议) / [HyperTTS](https://github.com/Vocab-Apps/anki-hyper-tts) (`GPL-3.0`) | 2026-11/12 活跃 | 适合事后一键批量刷新几千张历史卡片或批量补全语音 | **不适合做主链路**：阅读网页当下无法即时看懂句法与勾选目标词；强依赖桌面 Qt 环境，AnkiDroid/iOS 不可触发；Smart Notes 强绑付费点数 |

> **可直接复用的轮子/模式**：AnkiConnect 客户端可参考或引入 MIT 协议的 [kitschpatrol/yanki-connect](https://github.com/kitschpatrol/yanki-connect)（TS 强类型，2026-12 维护）；扩句与清洗可参考 MIT 协议的 ODH `cutSentence` + `DOMPurify`；模板字段映射解耦思路借鉴 Yomitan。

### 3. 英语「生词 + 语法」卡片建模与双固定 Note Type 设计

依据 [SuperMemo Twenty Rules](https://www.supermemo.com/en/blog/twenty-rules-of-formulating-knowledge)（1999）、[Refold Targeted Sentence Cards](https://refold.la/) 与 [Anki Deck Options / Card Generation](https://docs.ankiweb.net/manual/deck-options)，**把「阅读理解（详尽面板）」与「间隔复习（原子闪卡）」彻底解耦**：

| 卡片模型 | 推荐占比 | 适用知识点 | 记忆与工程优劣 |
| :--- | :--- | :--- | :--- |
| **模型 A：Targeted Sentence Card (`WithAnki_TSC_v1`)** | **~80%** | 生词、熟词僻义、短语动词/习语（含不连续搭配） | 3–5 秒/卡，正面展示原句并仅高亮 **1 个**目标词/搭配，背面直出**当前语境单一精准释义**，完整句法树与译文默认收进背面 `<details>` 折叠块；第一字段 `TargetKey` 天然支持防重 |
| **模型 B：Cloze Deletion (`WithAnki_GrammarCloze_v1`)** | **~20%** | 倒装、虚拟语气、介词/固定搭配、从句引导词等主动产出语法点 | **必须使用独立 Cloze Note Type**；每条 Note 限 1（最多 2）个挖空，且**强制带精准 `::hint`**（如 `{{c1::did we realize::倒装语序}}`）防止开放式多解 |
| **一句多生词（i+2 / i+3）处理** | 按需拆分 | 单个长难句含多个想记的词/结构 | **拆成多条原子 Note**（同属一个 `SentenceGroupID`），绝不用 `Word1/Word2` 写死多槽位；导入队列中主动打散新卡顺序，弥补跨 Note 不触发 Sibling Burying 的短板 |

**`WithAnki_TSC_v1` 推荐核心字段骨架（后续版本只追加可选字段，不删改已有字段）**：
- `TargetKey`（首字段判重键，如 `lemma｜#contextHash` 或纯 `lemma`）｜`TargetDisplay`（规范词形/搭配）｜`SentenceMarked`（预编译 `<mark class="wa-hl">` 安全 HTML）｜`SentencePlain`（纯文本，供检索与 TTS 兜底）
- `MeaningContext`（当前语境一句话精准释义，背面主评分项）｜`IPA_POS`（音标+词性）｜`AudioSentence` / `AudioTarget`（离线 MP3，模板用 `{{#AudioSentence}}{{AudioSentence}}{{/AudioSentence}}{{^AudioSentence}}{{tts en_US:SentencePlain}}{{/AudioSentence}}` 自动降级）
- `GrammarNotes`（静态 HTML，放入背面 `<details><summary>句法与用法解析</summary>...</details>`）｜`SentenceTrans`（自然译文）｜`SourceMeta`（来源 URL/标题/`SentenceGroupID`）｜`EnableAudioCard`（条件生卡开关，填 `1` 额外生成听力卡）

**生词识别防过载 4 步漏斗**（防止 LLM 瞎猜生词）：
1. **本地零成本预筛**：内置 [NGSL](https://www.newgeneralservicelist.com/)（约 2,809 核心词族，覆盖常规文本 92%–94%）与 [Oxford 3000/5000](https://www.oxfordlearnersdictionaries.com/)（映射 CEFR A1–C1），词形还原后按用户自选水平隐藏已知高频词。
2. **Anki 库内实时去重**：调用 AnkiConnect 查询已有 `TargetKey`，已在库词默认不勾选，仅打徽章提示“已在库（熟词僻义可另建卡）”。
3. **LLM 补盲“隐性难点”**：专攻词频表抓不到的**熟词僻义**、**不连续短语动词/习语**与**核心句法结构**，推荐 1–2 项。
4. **人机勾选 + i+1 软护栏**：用户在 Side Panel 点选确认后再入库，单句勾选 > 3 项时轻提示拆卡或精选。

### 4. 2026 年底高性价比 LLM 与 TTS 成本测算

#### (1) LLM 文本结构化抽取（核对日期：2026-12-17，USD / 1M tokens）

> 月度成本假设：**20 句/天 × 30 天 = 600 句/月**；关闭 Thinking 模式；每句 Input ≈ 1,000 tokens（0.60M/月），Output ≈ 600 tokens（0.36M/月）。

| 模型 | 来源等级 | Input / Cache | Output | 月估算成本（无缓存） | 关键工程注意点 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Anthropic `Claude Haiku 5.5`** | T1 ([Claude Pricing](https://platform.claude.com/docs/en/about-claude/pricing)) | \$0.10 / \$0.01 | \$0.50 | **\$0.24 / 月** | 当前性价比标杆；浏览器扩展直连**必须加头 `anthropic-dangerous-direct-browser-access: true`** |
| **DeepSeek `deepseek-flash`** (`V4.1-Flash-1214`) | T1 ([DeepSeek Pricing](https://api-docs.deepseek.com/quick_start/pricing/)) | \$0.15(谷) / \$0.30(峰) | \$0.60(谷) / \$1.20(峰) | **\$0.31(谷)–\$0.61(峰)** | 旧 `deepseek-chat` 已退役；**务必关闭默认 thinking 模式**防输出 token 暴涨；峰段为周一–五 UTC 01–04 & 06–10 |
| **OpenAI `gpt-4o-mini` / `gpt-5-mini`** | T2（见缺口） | `4o-mini` \$0.15 / `5-mini` \$0.25 | `4o-mini` \$0.60 / `5-mini` \$2.00 | **\$0.31 / \$0.87** | `gpt-4.1` / `4.1-mini` 官方已标 Deprecated；`json_schema` + `strict: true` 约束解码最稳 |
| **Google `gemini-3.5-flash-lite`** | T1 ([Gemini Pricing](https://aistudio.google.com/docs/pricing)) | \$0.30 | \$2.50（含 thinking） | **\$1.08 / 月** | 支持 `responseJsonSchema`；未关 thinking 会跳至约 \$2.88/月；AI Studio 免费档会用数据训练模型 |

#### (2) 发音（TTS）方案对比（月基准：600 句 ≈ 81,000 字符 / 4,500 秒）

| 方案 | 计费与月估算 | 跨端一致性 | 2026-12 稳定性与合规实况 | 推荐角色 |
| :--- | :--- | :--- | :--- | :--- |
| **Azure Neural TTS (REST)** | **F0 免费 500K 字符/月 → \$0**（超额约 \$15/1M 字符） | 存 MP3 进 `collection.media`，全端一致 | 官方合法离线缓存；F0 限频约 20 req/min 足够自用；扩展加 `host_permissions` 可绕开网页 CORS | **默认主力（最优）** |
| **Google `gemini-3.8-flash-lite-tts`** | 2026 年底 \$0.68/月 → **2027-01-01 起翻倍至 \$1.35/月** | 存 MP3 全端一致 | [Gemini Pricing](https://aistudio.google.com/docs/pricing) 一手确认 2027-01-01 涨价 | 单厂商极简备选 |
| **Anki 原生 `{{tts en_US:...}}`** | **\$0**（零同步流量） | 差（Linux 机械音/无声，各端音色名不互通） | 零外部依赖、合规 | **模板级必配兜底** |
| **`edge-tts` / OpenAI 旧 TTS / Forvo** | \$0 / ~\$1.22 / 付费 | 差异大 | `edge-tts` 遭 `Sec-MS-GEC` 轮换频发 403；OpenAI `tts-1` / `gpt-4o-mini-tts` 2027 上半年停服；**Forvo 严禁缓存且 2h 过期** | **均不建议作默认方案** |

---

## 生产级约束、口径风险与边界

### 工程、成本与合规硬约束
1. **Chrome 142/145 Local Network Access (LNA) 与 MV3 通信拓扑**：[Chrome LNA 官方公告](https://developer.chrome.com/blog/local-network-access)自 Chrome 142 默认启用回环地址权限弹窗、Chrome 145 拆分为 `local-network` / `loopback-network`。**严禁在 Content Script 中直连 `127.0.0.1:8765` 或携带 LLM Key 发请求**；AnkiConnect 走 Background Service Worker 或 Side Panel（配 `host_permissions`），**LLM SSE 流式输出优先从打开的 Side Panel 直连**，避免 MV3 Service Worker 30 秒空闲回收断流。
2. **`chrome.sidePanel.open()` 同步手势铁律**：必须在用户点击/快捷键同步调用链中直接调用，前面插入任何 `await`（包括读 `chrome.storage`）都会直接报错失败。
3. **网页划词盲区兜底**：Chrome 内置 PDF Viewer 无法用普通 Content Script 读取 DOM 选区（需右键菜单 `contextMenus` 的 `info.selectionText` 兜底）；跨域 `iframe` 需 `all_frames: true`；开放 Shadow DOM 用 `Selection.getComposedRanges()`，封闭 `mode: 'closed'` 无法穿透；YouTube 字幕需单独解析字幕轨或等后续专项适配。
4. **AnkiConnect 运行期坑点**：`addNotes` 的笔记写入在原子事务内，但**媒体下载在事务外**；桌面端正打开某笔记编辑窗时会阻塞更新；`sync` 触发 Full Sync 会弹窗阻塞等待用户选择（Legacy 模式下其他请求 30 秒报 busy）。
5. **Anki 模板零 JS 与暗黑模式双类名铁律**：卡片必须**零 `<script>` 即可完整复习**（Desktop/AnkiMobile 复用 WebView 易报顶层 `let`/`const` 重复声明，iOS `localStorage` 不可靠）；暗黑样式同时匹配 `.nightMode` 与 AnkiDroid 历史类名 `.night_mode`；`<details>` 折叠块仅放背面，且 `<summary>` 高度 ≥ 44px 防手机误触翻面。
6. **许可证与密钥边界**：若目标 MIT 开源，严禁直接引入 `genanki-js`（AGPL-3.0）、`asbplayer`（AGPL-3.0）或复制 `Yomitan`/`Read Frog`（GPL-3.0）代码；BYOK API Key 仅存 `chrome.storage.local`（或仅内存 `session`），**严禁存 `chrome.storage.sync` 或网页 `localStorage`**；绝不爬取剑桥/牛津等版权词典音频。

### 口径与反事实提示
- **高 Star 不等于可复用**：Plasmo（13.3k★）已停更近 19 个月；Saladict（13.5k★）虽迁 MV3 但背负 755 个 Open Issues 与爬虫债；选型必须核对近 3 个月提交而非只看 Star。
- **LLM 账单最大的隐性倍率是 Thinking Token**：2026 年多款廉价模型默认或可选开启推理链（DeepSeek Flash、Gemini 3.5 Flash Lite 等），按 Output 单价计费；若忘记显式关闭 reasoning/thinking，真实月成本会膨胀 2–3 倍且首字延迟飙升。
- **AnkiConnect `API v1` 的版本覆盖率口径**：`API v1` 仅在 2026-11 后的 `26.x` 新版插件落地；如果希望兼容其他开源用户本机未更新的旧版 AnkiConnect，客户端应封装**「探测 `/api/v1` → 失败自动回退 Legacy v6」**的薄适配层。
- **BYOK 浏览器直连 CORS 差异**：`host_permissions` 能绕过浏览器 CORS，但 Chrome 仍会附带 `Origin: chrome-extension://<id>`；Anthropic 服务端会因此主动拒收（须加 `anthropic-dangerous-direct-browser-access: true`），其他中转/自建兼容接口也可能校验 Origin，必要时需实测或通过 MV3 `declarativeNetRequest` 处理。

---

## 未查清缺口与置信度

- **高置信（一手已核实）**：
  - AnkiConnect `26.12.7.0` 的 API v1/Legacy 能力边界、App Nap 自动抑制、`requestPermission` 流程；
  - WXT / CRXJS / Plasmo 维护状态与 Read Frog / Yomitan / asbplayer / ODH / Saladict / `anki-apkg-export` v5.0.0（含 `anki==26.09.3` CI 验证与确定性 ID）的源码与许可证现状；
  - Anki 官方模板机制（Card Generation、Cloze 隔离、Text/Packaged 导入限制、FSRS 与 Sibling Burying、夜间模式与 `{{tts}}`）；
  - Claude Haiku 5.5、DeepSeek Flash、Gemini 3.5/3.8 官方定价页原文与 2027-01-01 Gemini TTS 调价。
- **中/低置信（推算或间接证据）**：
  - OpenAI `gpt-4o-mini` / `gpt-5-mini` 具体标准单价与 `tts-1` / `gpt-4o-mini-tts` 精确到日的 2027 停服时间表（受官网动态定价表限制，由多源交叉核验）；
  - Azure Speech F0 500K 免费额度与 20 req/min 限流口径（多源交叉，未直拉区域计价器页面）；
  - 每天 20 句的月度总成本（基于每句 1,000 输入 / 600 输出 token 的显式假设推算）。
- **未查清缺口**：
  1. **Chrome 145+ 拆分 `loopback-network` 后对扩展 Service Worker / Side Panel 的实机边界**：需在目标 Chrome 版本开启 `#local-network-access-check` 做一次 5 分钟真机实测。
  2. **`sql.js` v1.17.0 在打包后给扩展带来的精确 WASM 增量体积**：受 GitHub API 匿名限流未拉到 Release 资产字节数（建议 `.apkg` 导出模块采用懒加载，不影响主包启动）。
  3. **OpenAI / Gemini / DeepSeek / OpenRouter / Azure TTS 在扩展直连下对 `Origin: chrome-extension://` 头的逐家实测响应**：除 Anthropic 已确认必填 header 外，其余供应商需在 PoC 中逐一实测。
  4. **Anki 25.x/26.x 移动端真机渲染细节**：模板定稿后需在桌面端（含 Linux）+ AnkiDroid + AnkiMobile 实测暗黑对比度、`<details>` 热区与 `{{tts}}` 回退。

---

## 建议下一步

1. **先敲定 2 个产品与工程拍板点，再进入 `oil-plan` 写实施计划**：
   - **拍板点 A（MVP 导入范围）**：MVP 阶段是否只做 **AnkiConnect 主通道（含离线本地待同步队列）**，还是首版就同时内置 **`anki-apkg-export` 离线 `.apkg` 导出**？
   - **拍板点 B（首版模型与语音默认配置）**：LLM 统一走 OpenAI-Compatible + Anthropic/Gemini 原生适配（BYOK），TTS 首版是否先采用 **Anki 模板内置 `{{tts}}` 零配置兜底 + 可选配置 Azure Speech F0 Key**？
2. **最小验证动作（PoC，约半天可跑通）**：用 WXT 初始化最小扩展，在 Chrome 145+ 实测「网页划句 → 同步唤起 Side Panel → 调用选定 LLM 返回纯文本 `surface_spans` JSON → 本地拼接 `<mark>` 高亮 → 经 Background 调 AnkiConnect 自动建 `WithAnki_TSC_v1` 并写入 1 条笔记」。
3. **带入 `oil-plan` 的硬约束清单**：
   - 架构：`WXT + TypeScript`，Side Panel 承载 LLM 流式学习与选词确认，Background 转发 AnkiConnect（支持 `/api/v1` 优先 + Legacy v6 降级）；
   - 数据契约：固定 2 套版本化零 JS Note Type（`WithAnki_TSC_v1` + `WithAnki_GrammarCloze_v1`），LLM 严禁输出原始 HTML / 字符偏移 / Cloze 括号字符串；
   - 体验防线：本地 NGSL/Oxford 词频预筛 + Anki 库去重 + i+1 软护栏 + 多原子卡入库错开排程。
