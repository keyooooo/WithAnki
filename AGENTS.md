# AGENTS.md — WithAnki 开发约定与架构红线

## 1. 项目硬约束（不可违背）

1. **包体与依赖红线**：`.output/chrome-mv3` 全目录未压缩大小 **≤ 250 KB**，严禁引入 `.wasm`（如 `sql.js`）、`.map` Source Map、`preact/compat`、React 或重型 AI/TTS SDK；构建产物中的 `content-scripts/content.js` 不得包含密钥字段、`localhost`/`127.0.0.1` 或设置存储键（均由 `scripts/check-bundle-size.mjs` 自动守门）。
2. **低 Token 红线**：主流程坚持单次 LLM Structured Output + 确定性代码校验（`src/core/compiler.ts`、`src/core/speak-compiler.ts`、`src/core/speak-cue.ts`），异常路径最多触发 1 次定向修复；严禁改回默认多轮自主 Tool-Calling Agent Loop；4 套英文 System Prompt 估算均须 ≤ 200 tokens（由单测强制守门）。
3. **零 JS Anki 模板红线**：`src/shared/speak-template.ts` 与 `src/shared/templates.ts` 中 4 套固定 Note Type（含默认 `WithAnki_SpeakChunk_v2` 双轨模板及经典 3 套）严禁包含 `<script>`，暗黑模式必须双匹配 `.nightMode, .night_mode` 及 `.nightMode .card, .night_mode .card`，已存在同名模板只校验必需字段齐全，绝不覆盖用户自改 CSS。
4. **单文件上限**：源码文件原则上 ≤ 400 行（硬上限 500 行，由 `scripts/check-bundle-size.mjs` 强制守门），新增独立逻辑优先拆出单一职责子模块。
5. **外部请求与网页隔离边界**：所有外部 HTTP `fetch` 必须经 `src/core/http-timeout.ts`（`fetchWithTimeout`）加超时并在 `try/catch` 内读取响应体；网页内容脚本与悬浮窗必须使用 `closed` Shadow DOM 并校验 `e.isTrusted`；明文展示字段在 `src/core/anki-client.ts` 写入边界统一做 HTML 转义。

## 2. 单一来源（SSOT）与模块边界

- `src/shared/ui-prefs.ts`：无密钥悬浮窗偏好（`UiPrefs`、`UI_PREFS_STORAGE_KEY`）与选区长度上限，供 `content.ts` 与 `sentence.ts` 安全引用，避免将配置或模板常量打入内容脚本。
- `src/shared/contracts.ts` & `src/shared/presets.ts`：配置、11 家 LLM 预设、消息协议、稳定错误码 `ErrorCode`、超时常量、Note Type 字段常量、语域标签与 SHA-256 键公式的唯一事实来源。
- `src/shared/prompts.ts`、`src/shared/speak-template.ts` & `src/shared/templates.ts`：低 Token 提示词/JSON Schema/紧凑示例与 4 套零 JS Anki 模板定义。
- `src/core/`：纯逻辑与外部客户端（`sentence.ts`、`text-match.ts`、`compiler.ts`、`speak-compiler.ts`、`speak-cue.ts`、`http-timeout.ts`、`llm-client.ts`、`llm-providers.ts`、`llm-validation.ts`、`anki-client.ts`、`tts-client.ts`、`dict-client.ts`、`queue-store.ts`、`import-orchestrator.ts`、`settings-store.ts`、`diagnostics.ts`、`floating-layout.ts`、`floating-overlay.ts`、`routing-guards.ts`、`background-rpc.ts`）。
- `src/entrypoints/`：
  - `content.ts`：零框架 Vanilla TS + `closed` Shadow DOM，仅依赖 `ui-prefs.ts`，不含密钥、不直连 `localhost`。
  - `background.ts`：面向侧边栏触发路径时同步首行调用 `chrome.sidePanel.open({ windowId })`，负责 `pendingSelection` 落盘、`DOCK_HANDOFF` 交接、`IMPORT_BATCH` 完整编排与 AnkiConnect/Azure/Dict 代理。
  - `sidepanel/`：Preact 极简界面（含 `useStudySession.ts`、`useSessionLifecycle.ts`、`useSessionActions.ts`、`session-bridge.ts`），直接发 LLM 请求避免 Service Worker 30s 休眠断流；`chrome.permissions.request()` 必须在设置保存点击事件首行同步触发。

## 3. 验证命令（分层门禁）

- **L0 静态检查**：`pnpm typecheck && pnpm lint`
- **L1 局部快测**：`pnpm vitest run <目标测试文件>`（测试必须全隔离，禁止触网、操作真实 Anki 或触发系统弹窗）
- **L2 合并全量门禁**：`pnpm check`（等价于 `pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm check:size`）

## 4. 高风险目录提醒

改动 `src/shared/contracts.ts`、`src/shared/templates.ts`、`src/shared/speak-template.ts`、`src/core/compiler.ts`、`src/core/speak-compiler.ts`、`src/core/anki-client.ts`、`src/core/import-orchestrator.ts`、`src/core/routing-guards.ts`、`src/core/background-rpc.ts`、`src/entrypoints/background.ts` 或 `wxt.config.ts` 时，属于数据契约/并发/权限高风险变更，合并前必须跑齐 `pnpm check` 并进行独立代码审查。
