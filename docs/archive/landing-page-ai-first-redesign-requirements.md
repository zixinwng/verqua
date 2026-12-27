# Verqua 落地页（Landing Page）AI-Native 与 Human-in-the-Loop 重构需求文档

- **文档状态**：定稿（已对齐全部产品决策与源码约束）
- **适用范围**：`apps/web/src/config/links.ts`、`apps/web/src/composables/useTheme.ts`、`apps/web/src/layout/AppLayout.vue`、`apps/web/src/pages/LandingPage.vue`、`apps/web/src/locales/{zh-CN,en-US}.ts` 及对应前端单测
- **核心定位**：
  1. 将落地页从“传统 5 步搜索规则后台”重塑为 **AI-Native 搜索质量运营平台（Human-in-the-Loop）**，正面传达核心主张：**让 1–2 名工程师就能撑起整支搜索质量团队，同时质量可验证、可审批、不翻车**；
  2. 将 **Cloudflare 在线 Demo（已预置 LLM Key）** 与 **GitHub 开源仓库（`zixinwng/verqua`）** 无缝串联，让访客既能一键进入 `/assistant` 对话 AI 助手，也能随时跳 GitHub 核验源码、架构或 3 分钟自托管；
  3. 严格延续 Verqua 高对比单色画布 + Geist Blue（`#0070f3` / `#52a8ff`）视觉体系与亮/暗双主题适配，所有交互控件统一使用 Element Plus。

---

## 1. 已拍板的产品决策

1. **首屏 H1（方案 A — 结果直击型）**：
   - 中文：`1–2 个人，撑起整支搜索质量团队。`
   - 英文：`Run a full search quality team with 1–2 engineers.`
   - 副标题中自然融入 `Verqua` 品牌词，阐明 AI-Native 分工（AI 扛下巡检、预标注、归因、规则起草与沙箱回放，人类守住盲测校准、确认门禁、L2 生产审批与线上护栏）。
2. **Cloudflare 在线 Demo LLM**：线上演示环境将预置可用 LLM Key，首屏说明条可直接邀请访客免配置体验 AI 助手对话（并保留公共演示环境勿录入真实密钥的提示）。
3. **精简信息架构（消除重复）**：将原本重叠的「4 张 AI 卡片 + 5 步模块」重组为：
   - **Block 1**：顶栏导航（含开源徽标、锚点、GitHub 外链、中英切换、亮/暗主题切换、登录 / 进入控制台）；
   - **Block 2**：Hero 首屏（价值主张 + 围绕真实 Demo 查询 `iphone16pro` 的 3 Tab 交互式 AI 实战演示）；
   - **Block 3**：AI-Native 与 Human-in-the-Loop（传统 4–5 人团队 vs 1–2 人 + Verqua 对比 + 3 道质量护城河 + 开放模型/启发式兜底条）；
   - **Block 4**：人机协同五步搜索质量闭环（每一步显式拆出 `AI 承担` 与 `人类把控` + 产出物）；
   - **Block 5**：开源生态与 3 分钟自托管（4 大技术亮点 + Docker / 本地源码 / `@verqua/sdk` 可复制代码卡片）；
   - **Block 6**：极性反转 CTA 横幅与开源页脚。
4. **搜索 AI 回答（RAG + SSE）权重**：作为 Hero 第 3 个 Tab 及按需开启的下一代搜索体验展示，增强平台完整度但不喧宾夺主。

---

## 2. 源码核验后的关键修正与约束

1. **真实 `@verqua/mcp` 工具名**（见 `packages/mcp/SKILL.md`）：
   - 演示轨迹必须使用真实工具名：`get_overview_summary`、`auto_diagnose_query("iphone16pro")`、`suggest_rules`、`preview_sandbox("iphone16pro")`。
   - **严禁**使用虚构工具名（如 `list_guardrail_alerts`、`diagnose_query`、`simulate_ruleset_diff`）。
2. **真实 `@verqua/sdk` 签名**（见 `packages/sdk/src/client.ts` 与 `packages/runtime/src/types.ts`）：
   - 使用 `createVerquaClient({ baseUrl, apiKey, projectSlug })`、`search({ query, page_size })` 与 `trackGatewayClick({ trace_id: serp.meta.trace_id, item_id, rank })`。
3. **「进入控制台」路由修正**：`LandingPage.vue` 中的 `goConsole()` 不再硬编码 `/overview`，改为复用 `resolveLandingPath(...)`（默认进入 `/assistant`）。
4. **共享主题切换逻辑**：抽取 `apps/web/src/composables/useTheme.ts`（统一复用 `verqua-theme` `localStorage` key 与 `document.documentElement.classList.toggle("dark")`），供 `LandingPage.vue` 与 `AppLayout.vue` 共用。
5. **文案禁用词护栏**（`apps/web/src/page-header-consistency.test.ts`）：
   - `zh-CN.ts` 与 `en-US.ts` **严禁出现**：`驾驶舱`、`工作台`、`中心`、`Cockpit`、`Workbench`、`\bcenter\b`、`发布与审批`、`Discover Issues`、`Find Issues`、`Releases & Approvals`、`Release & Approval`、`Approval Center`。
   - `发现问题` 仅在白名单自然语言键（`landing.ctaBody`、`landing.featuresSubtitle`、`login.panelBody`）中允许，其余新增文案一律规避。
   - 统一使用 `AI 自动修复` / `Autopilot`、`人工仲裁` / `Arbitration`、`指挥台` / `总览` 等合规表述。
6. **UI 与 i18n 自动化守卫**：
   - 所有交互控件使用 Element Plus（`ElButton`、`ElRadioGroup size="small"`、`ElRadioButton`、`ElIcon`、`ElMessage`），禁止原生 `<select>`、`.sl-button`、`.sl-segmented`、`ElDrawer`。
   - `zh-CN.ts` 与 `en-US.ts` 键结构、占位符完全一致，`en-US.ts` 不含中文字符（`apps/web/src/i18n.test.ts`）。
   - 保留既有 `data-test`：`landing-page`、`landing-console`、`landing-login`、`landing-demo-login`、`landing-login-secondary`、`landing-demo-login-cta`、`landing-error`、`landing-feature-{eval,cases,rules,experiments,gateway}`。
   - 新增 `data-test`：`landing-github-nav`、`landing-github-hero`、`landing-github-cta`、`landing-theme-toggle`、`landing-ai-showcase`、`landing-ai-tab-{assistant,autopilot,ai_answer}`、`landing-selfhost-copy`。

---

## 3. 外部链接与常量规范

在 `apps/web/src/config/links.ts` 中集中维护，支持环境变量覆盖：

- `GITHUB_REPO_SLUG`: `import.meta.env.VITE_GITHUB_REPO_SLUG?.trim() || "zixinwng/verqua"`
- `GITHUB_REPO_URL`: `https://github.com/${GITHUB_REPO_SLUG}`
- `GITHUB_SELF_HOST_URL`: `${GITHUB_REPO_URL}/blob/main/docs/guides/self-hosting.md`
- `GITHUB_ARCHITECTURE_URL`: `${GITHUB_REPO_URL}/blob/main/docs/guides/architecture.md`
- `GITHUB_ISSUES_URL`: `${GITHUB_REPO_URL}/issues`
- `LICENSE_LABEL`: `"AGPL-3.0"`（SDK: `"Apache-2.0"`）
- 所有外链统一使用 `target="_blank" rel="noopener noreferrer"`。

---

## 4. 六大区块详细设计

### Block 1：顶栏导航（Header）
- 左侧：`<BrandMark :size="28" />` + `Verqua` + `AGPL-3.0` 开源标签芯片（外链 GitHub 仓库）。
- 中间（`>= 960px` 显示）：3 个平滑滚动锚点：`人机协同`（`#ai-native`）、`闭环工作流`（`#workflow`）、`开源与自托管`（`#self-host`）。
- 右侧：GitHub 按钮（`landing-github-nav`）、`LocaleToggle`、亮/暗主题切换（`landing-theme-toggle`，`Sunny`/`Moon`）、已登录时显示「进入控制台」（`landing-console` → `resolveLandingPath`）、「账号登录」（`landing-login`）。

### Block 2：Hero 首屏 + `iphone16pro` 3-Tab 交互演示
- **左侧**：
  - Eyebrow：`AI-Native 搜索质量平台 · Human-in-the-Loop · 开源可自托管`
  - H1：`1–2 个人，撑起整支搜索质量团队。`
  - 副标题：强调 **Verqua** 用 AI 扛下巡检、预标注、归因、规则起草与沙箱回放，人类只把控盲测校准、确认门禁、L2 审批与线上护栏；零侵入架在 Elasticsearch、OpenSearch 或任意 REST 引擎之上。
  - CTA 组：`一键体验在线 Demo`（`landing-demo-login`）+ `查看 GitHub 源码`（`landing-github-hero`）+ `使用其他角色登录`（`landing-login-secondary`）。
  - 在线 Demo 说明条：说明已预置 `396` 条商品、4 个角色账号与可用 AI 助手 LLM，免配置直接对话体验（公共演示环境，请勿录入真实密钥）。
- **右侧（`landing-ai-showcase`，`<ElRadioGroup size="small">` 切换）**：
  1. **Tab 1：`AI 诊断与提案`（`assistant`，默认）**：模拟用户提问 → 真实 MCP 只读工具轨迹（`get_overview_summary` → `auto_diagnose_query("iphone16pro")` → `suggest_rules` → `preview_sandbox("iphone16pro")`）→ 诊断结论摘要 → **`write_confirm` 人工确认门禁**（明确 L2 生产审批与结题不对模型开放）。
  2. **Tab 2：`沙箱与质量门禁`（`autopilot`）**：展示 `iphone16pro` 优化前后 Before → After SERP 排名变化（手机壳降权移出 Top3、官方旗舰机升至 `#01`）+ `+0.18 NDCG@10` / `-42% 配件误召回` + 回归门禁 `PASS` + 实验护栏状态。
  3. **Tab 3：`AI 回答（可选）`（`ai_answer`）**：展示主搜毫秒返回 + 异步 SSE 流式回答（带 `[1][2]` 引用溯源角标、`TTFT 310ms`、5 维质量评分与 `防虹吸护栏：正常` 状态条），注明按项目开关启用。

### Block 3：AI-Native 与 Human-in-the-Loop（`#ai-native`）
- 标题与副标题点明「为什么 1–2 人能做出团队级质量」。
- **对比双栏卡**：
  - **传统搜索团队（4–5 人协作）**：专职标注、搜索运营、策略研发、实验分析跨表扯皮，迭代周期按周计，上线全靠人肉回归。
  - **1–2 人 + Verqua（AI-Native）**：AI 扛下巡检、预标注、归因、规则草案与沙箱回放，人类专注关键仲裁、确认与放行，闭环压缩到小时级且每一步可追溯。
- **三道 Human-in-the-Loop 质量护城河**（3 列等高卡片）：
  1. **盲测校准与回归门禁**：LLM 预标注先提速，人工仲裁与盲测校准保真，基线/候选回归门禁不过线禁止放行。
  2. **对话内 `write_confirm` 门禁**：复用 `@verqua/mcp` 真实工具源并继承 RBAC 与项目隔离，写操作一律暂停等待人工在对话内确认。
  3. **L2 人工审批与线上护栏**：API Token、AI 与自动化一律禁批（`403 human_approval_required`），默认 `dual_review`，叠加 SRM 与零结果/防虹吸护栏自动告警。
- **底部工程说明条**：开放模型与启发式兜底——支持任意 OpenAI 兼容模型提供方，未配置 Key 时诊断、归因与规则建议等后台链路自动切启发式兜底。

### Block 4：人机协同五步搜索质量闭环（`#workflow`）
- 桌面端 5 列等高网格，保留 `data-test="landing-feature-{eval,cases,rules,experiments,gateway}"`：
  - 每列明确展示：**序号 + 标题 + 一句话描述 + `AI 承担` 行 + `人类把控` 行 + 底部产出物**。
  - 五个环节：`01 离线评测` / `02 问题治理` / `03 策略与模型` / `04 流量实验` / `05 在线网关`。

### Block 5：开源生态与 3 分钟自托管（`#self-host`）
- 左侧：标题 + 4 条架构亮点（引擎中立、双开源协议 `AGPL-3.0` + SDK `Apache-2.0`、AI Agent 就绪 `@verqua/mcp` + `@verqua/cli`、双运行时与双数据库 Docker Compose / Cloudflare Workers + D1）。
- 右侧：`<ElRadioGroup size="small">` 切换 `Docker Compose` / `本地源码` / `SDK 接入` 3 段代码，支持右上角一键复制（`landing-selfhost-copy` + `ElMessage.success`），底部附 GitHub / 自托管指南 / 架构文档外链。

### Block 6：极性反转 CTA 横幅与开源页脚
- 极性反转（`var(--ink)` 背景 / `var(--on-ink)` 前景）CTA 横幅，双按钮：`一键体验在线 Demo`（`landing-demo-login-cta`）+ `访问 GitHub 仓库`（`landing-github-cta`）。
- 页脚：品牌标识 + 双协议徽标 + 4 个外链（GitHub / 架构文档 / 自托管指南 / 提交 Issue）+ 公共 Demo 免责声明。

---

## 5. 验收标准与验证命令

在独立工作树（分支 `feat/landing-ai-native-redesign`）中执行并通过：

```bash
pnpm --filter @verqua/web test
pnpm --filter @verqua/web typecheck
pnpm --filter @verqua/web build
```

覆盖范围：`landing.test.ts`、`pages.test.ts`、`i18n.test.ts`、`ui-consistency.test.ts`、`global-ux-standards.test.ts`、`page-header-consistency.test.ts` 全部绿灯，亮/暗主题与中/英文 4 种组合排版完整无溢出。
