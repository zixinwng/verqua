# Verqua — AGENTS.md

## 项目概览与技术栈
- **定位**：Verqua 是将 SearchLab 体系下的 5 个独立项目（`QueryJudge`、`CaseLoop`、`RulePilot`、`TrafficLab`、`SearchGateway`）整合为单一产品的一体化搜索质量平台，覆盖「离线评估 → Badcase 治理 → 规则生成与沙箱回放 → 线上实验分流 → 线上搜索接管」闭环。
  - **模块边界**：`eval`（继承 QueryJudge：评估、质检、LLM 预标注、回归门禁）、`cases`（继承 CaseLoop：Badcase 收集/分诊/闭环）、`rules`（继承 RulePilot：规则生成/编译/校验/交付）、`experiments`（继承 TrafficLab：实验分流/遥测/分析）、`gateway`（继承 SearchGateway：运行时内核/适配器/演示搜索/在线 HTTP 接管层，作为平台数据面基础设施而非租户可开关模块）。
  - **架构基线**：详见 [`openspec/specs/verqua-architecture.md`](./openspec/specs/verqua-architecture.md)。
- **已锁定架构决策**：
  1. **数据库方言**：同时支持 **SQLite / Cloudflare D1** 与 **PostgreSQL**，继承 QueryJudge 的 `drizzle/` + `drizzle-pg/` 与 `pnpm build:pg` 校验机制。
  2. **前端 UI 与导航**：继承 QueryJudge 方案（纯 `ui-kit` + 轻量原语，不引入 Element Plus）；采用「顶部 Nav 一级菜单（模块切换）+ 左侧 Sidebar 二级菜单（模块内页面）」。
  3. **模块化开关**：租户级 `enabled_modules`（`eval | cases | rules | experiments`）同时作用于顶部 Nav 显示、前端路由守卫、后端 API 中间件与内部事件总线。
  4. **历史数据与 Demo**：不迁移旧库历史数据，采用全新基线 Schema（`0001_init`）；Demo 数据后续单独策划。
- **技术栈**：pnpm `10.30.3` Monorepo、TypeScript `5.9`（`strict` + project references，`ES2022` / `NodeNext`）、Hono、Drizzle ORM（SQLite/D1 与 PostgreSQL 双方言）、Vue 3 + Pinia + Vue I18n + 纯 `ui-kit`、Vitest `3.x`、Node.js `>=22.12`。
- **当前状态**（2026-12-15）：**Wave 0 脚手架完成**。已建立根配置（`.gitignore`、`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`tsconfig.json`）、15 个 Workspace 最小可编译骨架（`packages/*` 12 个 + `apps/*` 3 个）、`scripts/build-pg.mjs` 占位入口与架构基线规格，尚未搬运业务代码与依赖。
- **目录结构**：
  - 根配置：`.gitignore`、`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`（严格模式 / project references 支持 / `ES2022` + `NodeNext`）、`tsconfig.json`（15 个包 references）
  - `packages/shared` (`@verqua/shared`)：跨模块共享契约类型、Schema 原语与通用工具
  - `packages/runtime` (`@verqua/runtime`)：确定性搜索运行时内核（沙箱与线上同源）
  - `packages/adapters` (`@verqua/adapters`)：统一搜索引擎适配层与协议实现
  - `packages/demo-search` (`@verqua/demo-search`)：内置演示搜索引擎与种子数据集
  - `packages/platform` (`@verqua/platform`)：平台域（租户、认证、项目、模块开关、内部事件总线、数据库 Schema 与迁移）
  - `packages/eval` (`@verqua/eval`)：评估模块（标注、质检、LLM 预标注/校准、回归门禁）
  - `packages/cases` (`@verqua/cases`)：Badcase 治理模块（收集、分诊、生命周期）
  - `packages/rules` (`@verqua/rules`)：规则模块（规则生成、编译、沙箱回放、交付）
  - `packages/experiments` (`@verqua/experiments`)：实验模块（分流、遥测、流量分析）
  - `packages/sdk` (`@verqua/sdk`)：TypeScript 公共 API SDK
  - `packages/cli` (`@verqua/cli`)：Verqua 命令行客户端
  - `packages/mcp` (`@verqua/mcp`)：MCP 服务端（暴露 Verqua 能力）
  - `apps/api` (`@verqua/api`)：Verqua HTTP API 宿主（Hono，SQLite/D1 + PostgreSQL 双方言）
  - `apps/gateway` (`@verqua/gateway`)：在线搜索接管网关（Node 22 与 Cloudflare Workers 双运行时）
  - `apps/web` (`@verqua/web`)：Vue 3 控制台（Pinia + Vue I18n + 纯 `ui-kit`；顶部 Nav + 左侧 Sidebar）
  - `scripts/build-pg.mjs`：PostgreSQL 校验/构建占位脚本（后续 Wave 接入 `drizzle-pg/` 装配与校验）
  - `openspec/specs/verqua-architecture.md`：Verqua 架构基线（5 合 1 边界、表命名空间、事件总线、模块开关）
- **常用构建与测试命令**：
  - `pnpm install`：安装 workspace 依赖
  - `pnpm -r typecheck`：逐包类型检查（`tsc -b`，当前 15 个包全部通过）
  - `pnpm test`：逐包运行 Vitest（当前 `--passWithNoTests` 占位）
  - `pnpm build`：根 `tsc -b` 按 project references 构建全部 15 个包到各自 `dist/`
  - `pnpm build:pg`：PostgreSQL 校验/构建入口（Wave 0 占位，后续接入双方言装配）
  - `pnpm clean`：清理 `dist` 与 `*.tsbuildinfo`

---

## 1. 事实来源与上下文边界（Source of Truth）
- 本项目的**唯一事实来源**是 `openspec/specs/` 与当前实际源码及测试用例。
- `openspec/changes/archive/` 及历史归档目录仅供追溯，**严禁作为新功能开发的依据**。
- 参考源仓库（`SearchLab/{QueryJudge,CaseLoop,RulePilot,TrafficLab,SearchGateway}`）仅作只读参考，**严禁修改原仓库**。

## 2. 知识库检索规范（Codebase Memory MCP First）
- 探索不熟悉的模块、追踪调用链（callers/callees）、分析跨模块影响面时，**必须优先调用 `codebase-memory-mcp`**（`get_architecture`、`search_graph`、`trace_path`、`get_code_snippet`）进行图谱结构化查询，禁止一上来就全仓库盲目 `grep` 或整文件通读以节省上下文配额。
- 得出结论后，再用精确源码片段做最终核验再动手修改。

## 3. 迭代工作流（OpenSpec Workflow）
- 所有新需求与架构变更统一走 OpenSpec 增量流程：
  1. 方案探索（`/opsx:explore` / `openspec-explore`）
  2. 生成提案与增量规格（`/opsx:propose` / `openspec-propose`）
  3. 按任务清单实施（`/opsx:apply` / `openspec-apply-change`）
  4. 验收后合并规格并归档（`/opsx:archive` / `openspec-archive-change`）
- **实施阶段 TDD 纪律（Red-Green-Refactor）**：执行 `apply` 阶段修改代码时，必须先编写失败测试（Red）并确认失败原因，再编写最小实现使测试通过（Green），最后做必要局部重构（Refactor）并复跑测试；遇到复杂 Bug 或高风险模块时，可按需触发独立 TDD / 调试技能。
- **证据优先（Evidence over claims）**：任何改动完成前，必须附上真实跑通的测试、类型检查或构建日志输出作为完成证据。

## 4. Andrej Karpathy LLM 编码行为准则（Karpathy Guidelines）
- **先想后写（Think Before Coding）**：不要默默猜测需求或隐藏假设；遇到需求歧义、多解方案或潜在冲突时，先停下来说明假设与权衡并向用户确认。
- **简洁优先（Simplicity First）**：只写满足当前需求所需的最小代码；绝不过度设计、不提前搞不必要的抽象，不添加未被要求的功能或配置开关。
- **外科手术式修改（Surgical Changes）**：只修改与当前任务直接相关的代码行；不要顺手重构无关代码、不乱改已有风格或注释；仅清理自己本次修改产生的无用导入或死代码。
- **目标驱动验证（Goal-Driven Execution）**：动手改代码前，先把需求转化为可验证的完成标准（如先写复现问题的测试或检查脚本），持续迭代直到全部验证通过。

## 5. 执行纪律与文档自维护
- **隔离分支与现场保护**：在独立特性分支或 Git Worktree 中执行变更；严禁直接修改主分支或跨出本仓库目录修改外部文件；任务失败或验证未通过时，严禁执行 `git reset --hard` 销毁现场。
- **自维护项目地图**：首个脚手架落地及后续每次新增/变更核心目录、技术栈、常用构建/测试命令或职责边界时，**必须顺手更新本文件顶部「项目概览与技术栈」**，保持文档与代码一致。
- **文档同步**：架构边界、表命名空间、事件总线或模块开关变更时，必须同步更新 `openspec/specs/verqua-architecture.md`。
- **精简结构化回执**：任务结束时，请按以下精简格式汇报：
  - **改动摘要**：列出关键变更点与涉及模块（1-5 条）。
  - **验证结果**：列出实际运行的测试/类型检查/构建命令及通过情况。
  - **文档同步**：说明是否更新了本仓库 `AGENTS.md` 或相关 `openspec/specs/`。
