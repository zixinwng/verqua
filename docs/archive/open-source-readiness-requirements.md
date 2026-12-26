# Verqua GitHub 开源就绪改造需求文档（精简个人背书版 · AGPL-3.0）

- **文档状态**：正式需求（已确认协议与定位，Agent 可直接按阶段实施）
- **开源定位**：自用优先 + 个人架构与工程能力公开背书（不追求社区 PR 运营，追求极简、专业、可验证的工程质感）
- **确认协议**：主仓库采用 **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)**，保留双授权（Dual-Licensing）商业空间；客户端集成包 `packages/sdk` 单独采用 **`Apache-2.0`**（避免传染性影响业务集成）
- **仓库归属**：保留在个人 GitHub 账号下（`zixinwng/verqua`）
- **适用范围**：仓库根目录、`apps/*`、`packages/*`、`scripts/*`、`docs/*`、`.github/*`

---

## 1. 改造范围总览

围绕“**零敏感泄漏 + 协议清晰 + 30 秒看懂架构深度 + 绿色 CI 可验证**”四个核心目标，精简掉重型开源社区运营模板（不做 `CODE_OF_CONDUCT.md`、不做复杂贡献流程、不做多渠道推广配置），聚焦以下 5 项高价值改造：

| 优先级 | 编号 | 改造项 | 涉及范围 |
| :--- | :--- | :--- | :--- |
| P0 | OSS-01 | 写入根目录 `LICENSE`（AGPL-3.0）+ `packages/sdk/LICENSE`（Apache-2.0），补全 17 个 `package.json` 元数据 | 根目录 + 17 个 `package.json` |
| P0 | OSS-02 | 清理个人云资源 ID 与个人 Workers 域名硬编码（`wrangler.jsonc`、`deploy-cloudflare.mjs`、`README.md`） | 3 个文件 + `.env.example` |
| P0 | OSS-03 | 重构英文主 `README.md` + 中文 `README.zh-CN.md`，将原 22KB 运维细节拆入 `docs/guides/` | `README.md`、`README.zh-CN.md`、`docs/guides/*` |
| P1 | OSS-04 | 补齐极简工程基座：`.github/workflows/ci.yml` + 轻量 `SECURITY.md` + 简洁 Issue 模板 | `.github/*`、`SECURITY.md` |
| P1 | OSS-05 | 仓库目录瘦身与品牌中性化（整理 `openspec/` 352 个过程文件、分层 `docs/`、去品牌化 `DESIGN.md`） | `openspec/`、`docs/`、`DESIGN.md`、`AGENTS.md` |

---

## 2. 分项详细改造需求

### OSS-01：补齐 AGPL-3.0 协议与 Monorepo 包元数据（P0）

1. **写入标准协议文件**：
   - 根目录新建 `LICENSE`：写入标准 **GNU AGPL v3.0** 完整文本。
   - `packages/sdk/LICENSE`：写入标准 **Apache License 2.0** 完整文本（并在 `packages/sdk/README.md` 或注释中注明客户端 SDK 单独适用 Apache-2.0）。
2. **批量补全全部 17 个 `package.json`**：
   - 覆盖根 `package.json`、`apps/{api,gateway,web}/package.json`、`packages/{adapters,cases,cli,demo-search,eval,experiments,mcp,platform,rules,runtime,sdk,shared,telemetry}/package.json`。
   - 统一补充：
     - `"license"`: 主仓库与除 SDK 外全部子包填 `"AGPL-3.0-only"`；`packages/sdk/package.json` 填 `"Apache-2.0"`。
     - `"repository"`: 指向 `zixinwng/verqua` 仓库地址（与 `git remote -v` 一致，子包附带 `"directory"` 字段）。
     - `"bugs"`、`"homepage"`、`"keywords"`。
3. **商业双授权与商标说明（写入 README 底部 License 段落）**：
   - 简明说明 2 句话：
     - 本项目主代码以 `AGPL-3.0` 开源（`packages/sdk` 以 `Apache-2.0` 开源）；如需闭源商用或企业授权，请通过 GitHub 联系作者获取商业许可。
     - “Verqua” 名称与品牌标识保留权利，二次分发不得冒充官方版本。

---

### OSS-02：个人标识与云资源 ID 脱敏（P0）

1. **`apps/api/wrangler.jsonc` 脱敏**：
   - 移除硬编码的真实 Cloudflare D1 `database_id`（已脱敏，原硬编码 D1 UUID），改为占位模板 `apps/api/wrangler.example.jsonc`（`database_id: "REPLACE_WITH_YOUR_D1_DATABASE_ID"`），并在 `.gitignore` 中忽略本地覆盖配置（或在 `wrangler.jsonc` 中保留占位符并在部署脚本提示通过环境变量/本地副本提供）。
2. **`scripts/deploy-cloudflare.mjs` 与 `README.md` 脱敏**：
   - 移除硬编码的个人 Workers 域名（含个人姓名拼音），改为要求通过环境变量 `VERQUA_PUBLIC_URL` 显式传入（未设置时清晰报错退出）。
3. **`.env.example` 安全强化**：
   - 在顶部增加生产密钥替换警告与 `openssl rand -hex 32` 生成示例命令。
4. **隐私巡检**：
   - 确认 `git ls-files` 不包含 `.env`、`.sqlite`、`.local/`、`opencode.json`、`.DS_Store` 等本地文件。

---

### OSS-03：重构“高质感个人背书型”双语 README 与专题文档拆分（P0）

#### 3.1 重构目标
原 `README.md`（22KB）像内部研发手册，外部读者前 30 秒抓不到重点。新版改为 **英文主 `README.md` + 中文 `README.zh-CN.md`**（顶部 `English | 简体中文` 互链），重点展示**系统设计深度、工程完整度与可运行体验**：

1. **Header**：项目名 + 一句话定位（*End-to-end Search Quality & Relevance Operations Platform — Eval, Badcase Governance, Rules & LTR, A/B Experiments, AI Answers & Fail-Open Gateway*）+ 语言切换 + Badges（CI、AGPL-3.0、Node >= 22、Docker）。
2. **Visual Preview + Live Demo**：
   - 预留 `docs/assets/hero-overview.png` 与 2–3 张核心界面图占位（评测/规则沙盒/流量实验/AI 回答）；
   - 提供在线 Demo 入口（指向 `<PUBLIC_DEMO_URL>` 占位，待绑定自定义域名后填入）与 1 组主演示账号。
3. **Architecture & Why Verqua**：
   - 用 3 条精炼要点说清定位：架在 Elasticsearch / OpenSearch / REST 搜索引擎之上的质量运营与在线治理层；
   - 配一张清晰的 Mermaid 系统架构图（展示业务请求 → Fail-Open Gateway → 上游引擎，以及离线评估 → Badcase 诊断 → 规则/管线/LTR/补全/AI 回答 → 线上实验的五步闭环）。
4. **Core Capabilities（覆盖全量已上线特性）**：
   - 离线评测与人机标注/仲裁、Badcase 归簇与 AI 诊断、规则/管线/Query Understanding/搜索补全/Open LTR 排序治理、AI 回答（RAG + SSE + 质量评测）、流量实验与护栏告警、零侵入 Fail-Open 网关与遥测数据面、生产变更双人审批与审计。
5. **Quick Start（3 分钟跑通）**：
   - 仅保留两种最短路径：`docker compose up -d --build` 与 `pnpm install && pnpm dev:fullstack`。
6. **Documentation Map**：将原 README 的长篇细节拆至 `docs/guides/`：
   - `docs/guides/self-hosting.md`（Docker Compose、PostgreSQL、环境变量全表、Cloudflare Workers 部署）
   - `docs/guides/architecture.md`（Monorepo 结构、数据流、审批与安全模型）
   - `docs/guides/connectors-and-sdk.md`（ES/OpenSearch/REST 连接器、`@verqua/sdk` 埋点与网关接入）
   - `docs/guides/demo-walkthrough.md`（4 个角色账号、双人审批演示、7 类植入 Badcase 说明）
7. **Status & License**：
   - 简明声明项目定位（*Built primarily for real-world search quality operations and as a showcase of end-to-end system architecture. Issues and technical discussions are welcome.*）+ `AGPL-3.0` / `packages/sdk: Apache-2.0` + 商业授权与商标声明。

---

### OSS-04：极简 GitHub 工程基座（P1）

只保留对“工程可信度”和“安全底线”真正有用的配置，不堆叠繁琐社区文件：

1. **`.github/workflows/ci.yml`（核心背书项，让仓库首页亮起绿色 CI 徽章）**：
   - 触发：`push` 到 `main` 与 `pull_request`；
   - 步骤：Node 22 + pnpm 10 → `pnpm install --frozen-lockfile` → `pnpm typecheck` → `pnpm test` → `pnpm --filter @verqua/web build` → `pnpm check:selfhost`。
2. **`SECURITY.md`**：
   - 简短说明：发现安全漏洞请通过 GitHub Private Vulnerability Reporting 私密提交，勿在公开 Issue 披露。
3. **精简 `.github/ISSUE_TEMPLATE/`**：
   - 仅放 1 个简洁的 `bug_report.yml`（复现步骤、环境、预期/实际行为），其余走空白 Issue，不增加繁琐模板。

---

### OSS-05：内部过程文件瘦身与品牌中性化（P1）

1. **`openspec/`（352 个文件）清理**：
   - 该目录属于内部 AI 规范驱动开发的过程产物，占全仓近 30%。公开前建议从公开分支移除（或归档至私有备份分支），保持仓库信噪比。
2. **`docs/` 目录分层**：
   - 用户文档统一放在 `docs/guides/`；
   - 新增 `docs/README.md` 索引页，清晰区分「使用指南（`docs/guides/`）」与「历史架构设计/需求归档（`docs/archive/`）」。
3. **`DESIGN.md` 与 `AGENTS.md` 轻度审查**：
   - `DESIGN.md`：将直接引用第三方商业品牌（如 Vercel）分析的标题与措辞中性化为「Verqua Design System（高对比单色画布 + Geist 字体体系）」，避免不必要的品牌联想。
   - `AGENTS.md`：保留作为展示 AI 工程化协作能力的加分项，仅核查并清理任何个人本机路径。

---

## 3. 分阶段实施计划与验收标准

| 阶段 | 包含任务 | 验收标准 |
| :--- | :--- | :--- |
| **Phase 1（合规与脱敏）** | OSS-01（`LICENSE` + `packages/sdk/LICENSE` + 17 个 `package.json`）+ OSS-02（`wrangler.jsonc`、`deploy-cloudflare.mjs`、`.env.example` 脱敏） | 1. 根目录为 `AGPL-3.0`、`packages/sdk` 为 `Apache-2.0`；2. 全仓检索个人拼音及 D1 `database_id` 返回 0 匹配；3. `pnpm typecheck && pnpm test` 全通过 |
| **Phase 2（双语 README 与文档拆分）** | OSS-03（英文 `README.md` + 中文 `README.zh-CN.md` + `docs/guides/*` 4 篇专题指南） | 1. 中英文 README 结构一致且互链；2. 包含 Mermaid 架构图与 `docs/assets/` 截图位；3. 所有新特性（AI 回答/补全/LTR/QU）均已覆盖 |
| **Phase 3（CI 绿灯与仓库瘦身）** | OSS-04（`.github/workflows/ci.yml`、`SECURITY.md`、`bug_report.yml`）+ OSS-05（清理 `openspec/`、整理 `docs/`、中性化 `DESIGN.md`） | 1. CI workflow 语法正确且本地验证全部命令通过；2. 仓库根目录整洁，无内部过程文件噪音 |
