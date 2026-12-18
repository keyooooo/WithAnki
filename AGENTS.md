# AGENTS.md — WithAnki 开发约定与架构红线

## 1. 项目硬约束（不可违背）

1. **包体硬红线**：`.output/chrome-mv3` 全目录未压缩大小 **≤ 250 KB**，严禁引入 `.wasm`（如 `sql.js`）、`.map` Source Map、`preact/compat`、React 或重型 AI/TTS SDK。
2. **低 Token 红线**：主流程坚持单次 LLM Structured Output + 确定性代码校验（`src/core/compiler.ts`），异常路径最多触发 1 次定向修复；严禁改回默认多轮自主 Tool-Calling Agent Loop；英文 System Prompt 估算 ≤ 200 tokens（由单测强制守门）。
3. **零 JS Anki 模板红线**：`src/shared/templates.ts` 中 3 套固定 Note Type 严禁包含 `<script>`，暗黑模式必须双匹配 `.nightMode, .night_mode`，已存在同名模板只校验必需字段齐全，绝不覆盖用户自改 CSS。
4. **单文件上限**：源码文件原则上 ≤ 400 行（硬上限 500 行），新增独立逻辑优先拆出单一职责子模块。

## 2. 单一来源（SSOT）与模块边界

- `src/shared/contracts.ts` & `src/shared/presets.ts`：配置、11 家 LLM 预设、消息协议、稳定错误码 `ErrorCode`、Note Type 字段常量与 SHA-256 键公式的唯一事实来源。
- `src/shared/prompts.ts` & `src/shared/templates.ts`：低 Token 提示词/JSON Schema/紧凑示例与 3 套零 JS Anki 模板定义。
- `src/core/`：纯逻辑与外部客户端（`sentence.ts`、`compiler.ts`、`llm-client.ts`、`llm-providers.ts`、`llm-validation.ts`、`anki-client.ts`、`tts-client.ts`、`dict-client.ts`、`queue-store.ts`、`import-orchestrator.ts`、`settings-store.ts`、`diagnostics.ts`、`floating-layout.ts`、`floating-overlay.ts`、`routing-guards.ts`、`background-rpc.ts`）。
- `src/entrypoints/`：
  - `content.ts`：零框架 Vanilla TS + Shadow DOM，不含密钥、不直连 `localhost`。
  - `background.ts`：同步首行 `chrome.sidePanel.open({ windowId })`、`pendingSelection` 落盘、`IMPORT_BATCH` 完整编排、AnkiConnect/Azure/Dict 代理。
  - `sidepanel/`：Preact 极简界面，直接发 LLM 请求避免 Service Worker 30s 休眠断流；`chrome.permissions.request()` 必须在设置保存点击事件首行同步触发。

## 3. 验证命令（分层门禁）

- **L0 静态检查**：`pnpm typecheck && pnpm lint`
- **L1 局部快测**：`pnpm vitest run <目标测试文件>`（测试必须全隔离，禁止触网、操作真实 Anki 或触发系统弹窗）
- **L2 合并全量门禁**：`pnpm check`（等价于 `pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm check:size`）

## 4. 高风险目录提醒

改动 `src/shared/contracts.ts`、`src/shared/templates.ts`、`src/core/compiler.ts`、`src/core/anki-client.ts`、`src/core/import-orchestrator.ts`、`src/entrypoints/background.ts` 或 `wxt.config.ts` 时，属于数据契约/并发/权限高风险变更，合并前必须跑齐 `pnpm check` 并进行独立代码审查。
