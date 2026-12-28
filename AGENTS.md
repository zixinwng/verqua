# Verqua — AGENTS.md

端到端搜索质量与相关性运营平台（离线评估 → Badcase 治理 → 规则/管线/QU/补全/Open LTR/AI 回答 → 线上实验 → 在线搜索接管）。本文件仅保留硬性工程约束与常用命令，细节见各指南与源码。

## 1. 目录边界与事实来源

- **数据面**（不受租户模块开关控制；核心必须纯 TS、零 Node 专属依赖以兼容 Node 22 / Workers / 浏览器，Node 入口隔离在 `cli.ts`/`./server`/`node.ts`）：`packages/{shared,runtime,adapters,demo-search,telemetry}`、`apps/gateway`。
- **平台底座**：`packages/platform` —— 租户/RBAC/项目审批策略（`approval_policy_json`）、`change_requests`、连接器、LLM、`search_api_keys`、`DomainEventBus` + Webhook、双库客户端与迁移。
- **业务模块**：`packages/{eval,cases,rules,experiments}`（表前缀 `eval_*`/`case_*`/`rule_*`/`exp_*`，遥测 `tel_*`，平台表无前缀）。**禁止**业务模块直接导入彼此内部实现或 Drizzle Schema，只经 `@verqua/shared` 契约、注入端口或内部事件协作。
- **应用与客户端**：`apps/api`（Hono，同时挂载 `/v1` 与 `/api`）、`apps/web`（Vue 3 + Pinia + Vue I18n + `ui-kit` + Element Plus）、`packages/{sdk,cli,mcp}`。
- **事实来源**：[`docs/guides/architecture.md`](./docs/guides/architecture.md) 与当前源码/测试为准；UX 与视觉规范见 [`DESIGN.md`](./DESIGN.md)；MCP 37 个工具见 [`packages/mcp/SKILL.md`](./packages/mcp/SKILL.md)；接入与部署见 `docs/guides/{connectors-and-sdk,self-hosting,demo-walkthrough}.md`。
- **文档边界**：`docs/archive/` 只读；`openspec/` 已加入 `.gitignore`，仅在本地保留供后续迭代（严禁提交至公开分支）。

## 2. 硬性约束与易踩点

- **双数据库方言（SQLite/D1 + PostgreSQL）**：Schema 由 `_verqua_migrations` 台账表与有序增量迁移追踪。**禁止修改已发布的 `0001_init` 及历史迁移**；后续 Schema 变更必须新增同包双库增量迁移 `000N_<desc>.sql`（同步 `src/db/schema.sqlite.ts`、`src/db/schema.pg.ts`、`drizzle/000N_*.sql`、`drizzle-pg/000N_*.sql`、`src/db/migrations.ts` 内联常量与 `*_MIGRATIONS` 数组），改完**必跑 `pnpm build:pg`**（按序重放全部迁移校验双方言累计等价）。迁移顺序固定 `platform → telemetry → eval → cases → rules → experiments`。跨包引用用索引化 `TEXT` id 并在 service/route 边界校验归属。
- **遥测溯源与不补零**：`MetricsReader` 与指标接口返回 `source`/`known`/`updated_at`；无数据时必须 `known: false`，**严禁补零**。`POST /v1/telemetry/events` 按 `event_id` 幂等，使用项目只写 ingest key（`vtk_...`，`x-verqua-ingest-key`）。
- **审批、权限与事件边界**：
  - 生产影响变更（外部 `http_pull` 遥测源启停/修改/拉数等）必须走 `change_requests` 单人人审（`owner`/`admin`/`project_admin`）。
  - 规则集/管线发布按项目 `approval_policy_json` 执行：默认 `dual_review`（本人提交禁自批 `409 dual_approval_required`），可选 `self_review` / `gate_auto_admit`（管线在 `gate_auto_admit` 下仍需人审）。
  - **API Token、AI、系统与自动化一律不得审批**（`403 human_approval_required`）。
  - `enabled_modules`（`eval|cases|rules|experiments`）同时约束顶部导航、路由 `meta.module`、`requireModule`（`403 module_disabled`）与事件订阅。
  - 业务事件（`eval.*`/`cases.*`/`rules.*`/`experiments.*`）发布时**必带非空 `projectId`**，消费者需幂等；合成门禁轮次不得自动发布 `eval.round.completed`。
- **在线服务鉴权与 Fail-Open**：`search_api_keys`（前缀 `vq_live_`，SHA-256 存储，scope `search|suggest|ai_answer|events`）经 `/platform/delivery/search-keys/active` 动态下发网关（支持 ETag 与静态密钥回退），按 `authMode`（`none|optional|required`）保护 `/v1/{search,suggest,ai-answer,ai-answer/stream,events/*}` 与 `/v1/projects/:projectSlug/*`；控制面不可达时网关必须 **fail-open**。`@verqua/sdk` 对齐 `apiKey`/`projectSlug`/`suggest`/`aiAnswer`/`streamAiAnswer`/`trackGateway{Click,Conversion}`。
- **Web 控制台硬规范**（详参 `DESIGN.md`）：
  - 交互控件唯一栈为 Element Plus（`ElSelect`/`ElInput`/`ElButton`/`ElRadioGroup`，经 `ui-kit/el-overrides.css` 桥接 `tokens.css`）；新建/编辑/确认/向导一律居中 `ElDialog`，`ElDrawer` 仅白名单 `pages/admin/AdminAuditPage.vue`（守卫：`apps/web/src/ui-consistency.test.ts`、`global-ux-standards.test.ts`）。
  - 重构页面保留既有 `data-test`；文案必同步 `zh-CN` 与 `en-US` 且占位符一致（`apps/web/src/i18n.test.ts` 强校验）。
  - 后端 DTO/客户端为手写，改接口同步 `apps/web/src/api/{types,client}.ts`。
- **开源协议、CI 与部署注意**：
  - 主仓库 `AGPL-3.0-only`（`LICENSE`）；`packages/sdk` 单独 `Apache-2.0`（`packages/sdk/LICENSE`）。CI 见 `.github/workflows/ci.yml`。
  - 品牌资产：`apps/web/src/ui-kit/BrandMark.vue`、`apps/web/public/favicon.svg`、`docs/assets/verqua-{logo,mark}.svg`。
  - `pnpm dev:fullstack` 默认持久化 `.local/verqua-dev.sqlite`（`--reset` 或 `VERQUA_RESET_DB=1` 重置）；Demo 账号统一密码 `verqua123`（`admin@verqua.dev`/`reviewer@verqua.dev`/`annotator@verqua.dev`/`ops@verqua.dev`），默认不预置 LLM Provider。
  - Cloudflare Workers 使用 `apps/api/wrangler.example.jsonc`（复制为被忽略的 `apps/api/wrangler.jsonc`）；`pnpm deploy:cloudflare` 必填 `VERQUA_PUBLIC_URL`，默认走低写入增量 D1 迁移（`--migrate-only` 仅迁移，`--reseed` 显式全量重灌 Demo）；`VERQUA_DEMO_MODE=true` 仅用于 Workers Free 10ms 预算（PBKDF2 1000 次迭代），**禁止**模块全局作用域调 `crypto.getRandomValues`。
  - 修改哈希或分桶逻辑后跑 `node scripts/generate-vectors.mjs` 更新 `contracts/vectors/`。

## 3. 常用命令

```bash
pnpm install --frozen-lockfile
pnpm test                                              # 全 workspace 测试（并发吃紧时可按包单跑）
pnpm --filter @verqua/<pkg> test <pattern>             # 聚焦运行（勿加 `--`，否则 Vitest 跑全量）
pnpm --filter @verqua/<pkg> exec vitest run test/foo.test.ts
pnpm typecheck                                         # 全包类型检查（web 用 vue-tsc）
pnpm build                                             # tsc -b（不产 Vite 产物）
pnpm --filter @verqua/web build                        # Web 控制台生产构建
pnpm build:pg                                          # Schema/迁移改动必跑（双方言门禁）
pnpm check:selfhost                                    # Dockerfile/Compose/.env.example/Nginx 静态校验
pnpm test:e2e                                          # demo-search + gateway smoke
pnpm test:e2e:fullstack                                # demo-search + API + gateway 真实 HTTP 闭环
pnpm dev:fullstack                                     # 本地全栈：demo-search 7801 + api 8790 + web 5173
VERQUA_PUBLIC_URL=https://... pnpm deploy:cloudflare   # Cloudflare Worker + D1 部署
```

交付前按改动面跑对应门禁：Schema → `pnpm build:pg`；Web → `typecheck` + `build`；跨模块 → `pnpm test:e2e:fullstack`。

## 4. 工作流与纪律

- **TDD 与本地 OpenSpec**：新需求/架构变更遵循 TDD（先红后绿再重构）；`openspec/` 仅本地保留（gitignored，禁止提交至公开分支），`docs/archive/` 不是事实来源。
- **证据优先**：完成前给出真实跑通的测试/类型检查/构建输出，不凭推测声称通过。
- **外科手术与隔离**：只改与任务相关的代码；在独立分支或 Git Worktree 中工作，失败时严禁 `git reset --hard`。
- **探索顺序**：结构性查询（符号、调用链、影响面）优先用 `codebase-memory-mcp`，再读源码核验；字面量/配置用 grep/read。
- **文档自维护**：保持本文件精简，细节沉淀至 `docs/guides/` 或对应包 README；改动时同步更新相关文档。
- **收尾回执**：按「改动摘要 / 验证结果 / 风险与后续」精简汇报。
