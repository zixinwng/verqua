# Verqua

Verqua 是面向搜索业务的**一体化搜索质量平台**：把离线评估、Badcase 治理、规则生成与沙箱回放、线上实验分流和在线搜索接管整合为一条可追溯的闭环。它由 5 个能力域组成（对应 `eval` / `cases` / `rules` / `experiments` 以及数据面网关与遥测），既可以作为统一控制台使用，也可以通过 HTTP API、`@verqua/sdk`、CLI 与 MCP 接入现有搜索链路。

## 五步搜索质量闭环

| 步骤 | 模块 | 你能做什么 | 控制台入口 |
| :--- | :--- | :--- | :--- |
| 1. 离线评测 | `eval` | 创建评测轮次、人工/AI 标注与仲裁、维护标准题库、执行回归门禁 | `/eval/rounds` |
| 2. Badcase 治理 | `cases` | 从低分查询导入/智能诊断 Badcase、AI 归簇、问题概览与生命周期治理 | `/cases/overview`、`/cases/items`、`/cases/clusters` |
| 3. 规则生成与沙箱回放 | `rules` | 管理规则集与阶段管线、查看规则建议与沙箱 Before/After 对比、发布审批、全局黑名单 | `/rules/pipeline`、`/rules/sandbox`、`/rules/releases`、`/rules/blocklist` |
| 4. 线上实验分流 | `experiments` | 创建流量实验、绑定已发布的规则集/管线版本、查看实验指标与护栏告警 | `/experiments/list` |
| 5. 线上搜索接管 | 网关与数据面 | `@verqua/gateway` 零侵入代理 `/v1/search`，执行规则、分流与 Fail-Open；遥测数据面收集埋点并汇总查询指标 | 网关 HTTP 服务 `/v1/search`、`/admin/connectors` |

平台底座提供租户/账号、项目隔离、模块开关、连接器、生产变更审批（`/admin/approvals`）与审计日志；所有涉及生产环境影响的变更都需要人工确认后执行。

## 5 分钟本地快速启动

环境要求：Node.js >= 22.12，pnpm（仓库声明 `pnpm@10.30.3`，可用 `corepack enable`）。

```bash
pnpm install
pnpm dev:fullstack
```

`pnpm dev:fullstack` 会自动在缺少构建产物时执行 `pnpm build`，随后同时启动：

- **Web 控制台**：<http://127.0.0.1:5173>（Vite 开发服务器，代理 `/api` 与 `/v1` 到 API）
- **API 服务**：<http://127.0.0.1:8790>（自动迁移 6 个包并幂等 seed `demo` 租户；默认使用仓库内持久化 SQLite `.local/verqua-dev.sqlite`）
- **Demo 搜索引擎**：<http://127.0.0.1:7801>（内置 `demo-v2` 396 条目录、13 个类目与七类可复现植入 Badcase）

终端会打印访问地址、演示账号、当前数据库路径与重置提示；按 `Ctrl+C` 会同时停止全部子进程。端口可通过环境变量覆盖：`WEB_PORT=5174`、`VERQUA_PORT=8791`、`DEMO_SEARCH_PORT=7811`。

未显式设置 `VERQUA_SQLITE_PATH`、`VERQUA_DATABASE_URL` 或 `VERQUA_PG_URL`（以及 `DATABASE_URL`）时，`pnpm dev:fullstack` 默认将 `VERQUA_SQLITE_PATH` 指向 `.local/verqua-dev.sqlite`（父目录自动创建且已加入 `.gitignore`），重启后用户创建的项目、连接器、规则、评测和实验都会保留。如需恢复干净 Demo 状态，启动时加 `--reset` 或设置 `VERQUA_RESET_DB=1`：

```bash
pnpm dev:fullstack --reset
# 或
VERQUA_RESET_DB=1 pnpm dev:fullstack
```

重置会在启动前清理本地 SQLite 文件（含 `-wal`/`-shm`/`-journal` 伴生文件），随后重新执行迁移与 Demo Seed；若配置的是 PostgreSQL 则不会删除数据库并打印跳过提示。

打开控制台后，可使用登录页「使用 Demo 账号登录」/首页「一键体验 Demo 控制台」快速进入；也可手动输入租户 `demo`、邮箱 `admin@verqua.dev`、密码 `verqua123`。

### Demo 账号与双人审批体验

| 账号 | 密码 | 租户角色 | 说明 |
| :--- | :--- | :--- | :--- |
| `admin@verqua.dev` | `verqua123` | `owner` | 可访问「系统设置」下的连接器、模块开关、API Token、审批队列等管理员页面（主搜 / 商家搜隐式 `project_admin`） |
| `reviewer@verqua.dev` | `verqua123` | `editor` | 可访问业务模块与「发布与审批」，不能进入 `/admin/*`；主搜 `editor`、商家搜 `viewer` |
| `annotator@verqua.dev` | `verqua123` | `viewer` | 主搜显式 `annotator`，登录后默认落地 `/eval/tasks` 体验人工标注与资格门禁 |
| `ops@verqua.dev` | `verqua123` | `admin` | 多管理员审批与审计演示账号，可访问管理员页面并处理生产变更审批 |

演示数据以当前时间为锚点铺开最近 14 天（`T-13 ~ T-0`）与最近 48 小时：`demo-v2` 商品目录（`packages/demo-search`，396 条、13 个类目、官方旗舰店/第三方店/违规测试店元数据与七类 Badcase）是所有评测样本、Badcase 快照、规则目标、实验事件和遥测 `item_id` 的唯一事实源；Seed 覆盖 4 个实验（正向显著运行中 / 零结果护栏告警 / 已结题 rollout / 已暂停）与 1 个商家搜草稿实验、3 条遥测拉数源同步记录、待双人审批的 `rp-main-search-main-v2` 与 `pl-semantic-rerank-v2`、待管理员处理的生产变更审批、校准/考试/金标/网关/Token/Webhook/审计等多日数据。为保留「未配置 LLM 时启发式兜底」体验，默认不预置任何带假密钥的 LLM Provider；如需真实 LLM 请在 `/admin/llm` 填写 API Key。

- **规则集 / 管线发布审批（`/rules/releases`）**：要求审批人与提交人不是同一账号。自我审批会返回 `409 dual_approval_required`。体验方式：在浏览器 A 用 `admin@verqua.dev` 登录，在管线详情或「发布与审批」中提交版本审批；再打开一个无痕窗口/另一浏览器，用 `reviewer@verqua.dev` 登录并批准该版本（或反过来由 reviewer 提交、admin 审批）。
- **生产变更审批（`/admin/approvals`）**：仅 `owner` / `admin`（或对应项目管理员）可批准、拒绝或执行；AI、自动化、API Token 与系统身份不能审批，单名人工管理员确认即可。批准后可点击「执行」应用变更（执行端幂等）。`reviewer@verqua.dev`（`editor`）无法访问该页面。

### LLM 提供方测试与未配置引导

在「系统设置 → LLM 提供方」（`/admin/llm`）操作列点击「测试连接」会调用 `POST /api/platform/llm-providers/:id/test`（仅 `owner` / `admin`），向已配置的 OpenAI 兼容提供方发送一次 `max_tokens: 1` 的最小模型探活请求（默认 8 秒超时），返回 `{ ok, latency_ms, model, error?, status? }`；成功时提示耗时，失败时明确提示原因（如 `401 密钥无效`、`404 模型不存在`、请求超时、配置不完整或上游错误）。Workers AI 提供方在 HTTP API 宿主中无法直接探活，会提示绑定未配置。

当租户没有可用的默认 LLM 提供方时，总览首页、AI 自动修复驾驶舱及「发现问题 → 智能新增」弹窗会展示非阻塞提示条，说明 AI 归簇/规则建议/智能诊断当前将使用启发式兜底；管理员会看到跳转 `/admin/llm` 的「配置 LLM 提供方」快捷按钮，非管理员仅显示联系管理员提示。

### 成员移除二次确认

「系统设置 → 成员与权限」（`/admin/members`）中移除租户成员或项目成员时都会弹出 `ElMessageBox.confirm` 二次确认，明确展示被移除成员的名称/邮箱与影响范围（失去当前租户及所有项目访问权限，或失去指定项目内的角色与访问权限）；取消不会调用删除接口。

## 个人设置、角色落地与中英文切换

- **账号设置与自助改密**：点击顶栏用户名（登录后任意角色的「账号设置」弹窗）可查看姓名、邮箱、当前租户角色与各搜索项目的有效项目级角色，并可修改登录密码。后端 `GET /api/platform/auth/me` 返回 `project_roles`（`owner`/`admin` 隐式为 `project_admin`，显式项目成员角色优先，其余按租户角色映射）；`POST /api/platform/auth/change-password` 校验当前密码及新密码强度（8–128 位且同时包含字母和数字），更新密码哈希、记录审计并返回轮换后的会话 Token。API Token 不能调用改密接口；当前密码错误返回 `400 invalid_current_password`，不会清掉登录态。

```bash
curl -s http://127.0.0.1:8790/api/platform/auth/change-password \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"current_password":"verqua123","new_password":"NewPass123"}'
```

- **按角色默认落地**：登录后若没有显式内部 `redirect` 参数，`annotator`（标注员）且租户启用了 `eval` 模块时默认进入 `/eval/tasks`（人工标注工作台）；`owner` / `admin` / `editor` / `viewer` 以及未启用 `eval` 的租户仍默认进入 `/overview`。显式内部跳转（如 `?redirect=/cases/items`）始终优先，外部地址（`https://...`、`//...`）会被忽略。
- **中英文切换**：控制台顶栏、登录页与首页均提供语言切换按钮（`LocaleToggle`，`data-test="locale-toggle"`），可在简体中文与英文间切换，选择保存到 `localStorage` 的 `verqua-locale` 键并同步 `<html lang>`；默认 `zh-CN`。`apps/web/src/locales/en-US.ts` 覆盖 `zh-CN.ts` 全量键与插值占位符，`apps/web/src/i18n.test.ts` 校验键集合一致、占位符一致且英文包不残留中文。后续若新增界面文案，必须同时补充 `zh-CN.ts` 与 `en-US.ts`。

## 搜索引擎连接器配置

在控制台进入「系统设置 → 连接器」（`/admin/connectors`）。新建/编辑连接器使用结构化表单，按 `type` 动态显示字段，并在新建时切换类型自动填充默认模板；勾选「高级 JSON 模式」可直接编辑原始配置 JSON 与密钥 JSON，保存时会保留未知自定义字段。

| 类型 | 关键 `config` 字段 | 可选 `secrets` |
| :--- | :--- | :--- |
| `demo` | `baseUrl`、`timeoutMs` | — |
| `elasticsearch` / `opensearch` | `baseUrl`、`index`、`timeoutMs` | API Key：`{ "api_key": "..." }`；基础认证：`{ "username": "...", "password": "..." }` |
| `rest_json` | `request.url`（也可用顶层 `endpoint`）、`request.method`、`response.items_path`、`response.fields`、`headers`、`timeoutMs` | Bearer：`{ "token": "..." }`；API Key：`{ "api_key": "..." }` |

Demo 租户启动时会自动创建指向 `DEMO_SEARCH_URL`（默认 `http://127.0.0.1:7801`）的 `demo` 连接器。也可以通过 API 创建连接器（需要管理员会话 Token）：

```bash
TOKEN=$(curl -s http://127.0.0.1:8790/api/platform/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@verqua.dev","password":"verqua123","tenant_slug":"demo"}' \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).token))')

curl -s http://127.0.0.1:8790/api/platform/connectors \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"name":"本地 Demo 搜索","type":"demo","config":{"baseUrl":"http://127.0.0.1:7801"},"is_default":false}'
```

连接器创建后可在控制台点击「测试连接」，调用 `POST /api/platform/connectors/:id/test`。

## 埋点接入（`@verqua/sdk`）

遥测数据面为每个搜索项目提供只写的项目级 ingest key（`vtk_...`）。可在控制台「系统设置 → 遥测与埋点」（`/admin/telemetry`）创建/吊销密钥、管理 HTTP Pull 拉数源与探查查询指标，也可通过管理 API 创建密钥（明文只在创建响应中返回一次）：

```bash
curl -s http://127.0.0.1:8790/api/telemetry/ingest-keys \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"project_id":"proj_demo_main","name":"web-sdk"}'
# → { "key": "vtk_...", "item": { ... } }
```

最小接入示例（浏览器或 Node 22 均可，使用 `@verqua/sdk` 通用埋点客户端）：

```ts
import { createTelemetryClient } from "@verqua/sdk";

const telemetry = createTelemetryClient({
  baseUrl: "http://127.0.0.1:8790",
  ingestKey: process.env.VERQUA_INGEST_KEY!, // vtk_...
  batchSize: 20,
});

await telemetry.track({
  event_name: "search",
  unit_id: "user_42",
  query: "降噪耳机",
  result_count: 12,
});
await telemetry.track({
  event_name: "zero_result",
  unit_id: "user_42",
  query: "防晒冰袖男",
  result_count: 0,
});
await telemetry.flush(); // 页面隐藏时可调用 telemetry.flushOnHide()
```

- 默认上报到 `${baseUrl}/v1/telemetry/events`，请求头带 `x-verqua-ingest-key`；也可直接 `POST /v1/telemetry/events`（body `{ "events": [...] }`）。
- 支持事件名：`search`、`impression`、`click`、`conversion`、`zero_result`、`feedback`；允许上报原始 `query`，服务端派生 `query_hash`；`event_id` 幂等，重复投递不会重复累计。
- 客户端批量发送、失败重试、队列有界且 fail-open；`sampleRate` 可采样。
- 指标查询示例：`GET /v1/telemetry/metrics/queries?project_id=proj_demo_main&query=降噪耳机&from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z&granularity=day`（返回带 `source`、`known`、`updated_at` 溯源；无数据时 `known: false`，不补零）。涉及遥测外部拉数源启用/修改/停用/同步等生产变更，请通过「系统设置 → 审批队列」（`/admin/approvals`）提交并人工确认后执行。

## 常用环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `VERQUA_PORT` / `PORT` | `8790` | API 监听端口 |
| `VERQUA_HOST` | `127.0.0.1` | API 监听地址 |
| `VERQUA_SQLITE_PATH` | `dev:fullstack` 默认 `.local/verqua-dev.sqlite`；独立启动 API 默认 `:memory:` | SQLite 文件路径（例如 `./data/verqua.sqlite`）；显式设置时覆盖全栈启动默认值 |
| `VERQUA_RESET_DB` | — | 设为 `1` 时 `pnpm dev:fullstack` 在启动前清理本地 SQLite 文件并重新迁移/seed（等效 `--reset`） |
| `VERQUA_PG_URL` / `VERQUA_DATABASE_URL` / `DATABASE_URL` | — | PostgreSQL 连接串（`postgres://...`）或 SQLite 文件路径；`VERQUA_PG_URL` 优先；显式设置任一数据库变量时 `dev:fullstack` 不再注入默认 SQLite 路径 |
| `VERQUA_SESSION_SECRET` | 开发默认值 | 会话签名密钥，生产必须替换为强随机值 |
| `VERQUA_ENCRYPTION_KEY` | 开发默认值 | 连接器/遥测密钥加密密钥，生产必须替换 |
| `VERQUA_AUTO_SEED` | 启用 | 设为 `false` 禁用启动时 `demo` 租户 seed |
| `DEMO_SEARCH_URL` | `http://127.0.0.1:7801` | Demo seed 连接器指向的搜索引擎地址 |
| `VERQUA_API_URL` | `http://127.0.0.1:8790` | Web Vite 开发代理目标；CLI/MCP 也接受 `VERQUA_BASE_URL` |
| `DEMO_SEARCH_PORT` | `7801` | `demo-search` 监听端口 |
| `WEB_PORT` | `5173` | `pnpm dev:fullstack` 的 Vite 端口 |
| `VERQUA_API_PORT` | `8790` | Compose 暴露的 API 主机端口 |
| `VERQUA_WEB_PORT` | `8080` | Compose 暴露的 Web 控制台主机端口 |
| `API_UPSTREAM` | `http://api:8790` | Compose Web 容器 Nginx 反代目标 |
| `GATEWAY_CONFIG` / `GATEWAY_CONFIG_FILE` | — | 网关 Node 入口 YAML 配置路径（模板见 `examples/`） |
| `GATEWAY_PORT` / `PORT`、`GATEWAY_HOST` | `8787`、`0.0.0.0` | 网关监听端口与地址 |
| `GATEWAY_INTERNAL_TOKEN` | — | 网关内部接口令牌（必填） |
| `RULEPILOT_BASE_URL` / `RULEPILOT_DELIVERY_TOKEN` | — | 规则下发与全局黑名单地址/令牌 |
| `TRAFFICLAB_BASE_URL` / `TRAFFICLAB_TOKEN` | — | 实验分流配置与埋点地址/令牌 |
| `CASELOOP_BASE_URL` / `CASELOOP_INGEST_TOKEN` | — | 零结果 Badcase 回流地址/令牌 |
| `GATEWAY_CONFIG_JSON` / `GATEWAY_CONFIG_YAML` | — | Cloudflare Workers 运行的网关配置 |

## Docker 自托管部署

根目录提供多 target `Dockerfile`、`docker-compose.yml`、`docker/nginx/default.conf.template` 与 `.env.example`，可在没有本地 Node 环境的服务器上拉起 API、Web 控制台与网关：

| Dockerfile target | 说明 | 端口 |
| :--- | :--- | :--- |
| `gateway`（默认） | 运行 `node apps/gateway/dist/cli.js`，非 root `node` 用户，兼容既有网关环境变量；不指定 `--target` 的 `docker build .` 仍产出网关镜像 | 8787 |
| `api` | 运行 `node apps/api/dist/node.js`，绑定 `VERQUA_HOST=0.0.0.0`，默认 `VERQUA_SQLITE_PATH=/app/data/verqua.sqlite` 并声明 `/app/data` 卷（自动迁移 + Demo Seed）；设置 `VERQUA_PG_URL` 切换 PostgreSQL | 8790 |
| `web` | 基于 `pnpm --filter @verqua/web build` 静态产物 + Nginx：SPA history 回退，反代 `/api` 与 `/v1` 到 `${API_UPSTREAM}` | 80 |
| `demo-search` | 可选演示检索引擎 `demo-v2`（Compose `demo` profile） | 7801 |

### 一键 Compose 启动

```bash
cp .env.example .env
# 生产环境务必替换 .env 中的 VERQUA_SESSION_SECRET、VERQUA_ENCRYPTION_KEY、GATEWAY_INTERNAL_TOKEN
docker compose up -d --build
```

- Web 控制台：<http://127.0.0.1:8080>（`VERQUA_WEB_PORT` 可覆盖）；API：<http://127.0.0.1:8790>（`VERQUA_API_PORT`）；网关：<http://127.0.0.1:8787>（`GATEWAY_PORT`）。
- API 数据持久化在命名卷 `verqua-data`（容器内 `/app/data`），`docker compose down` 不会清除数据；确需清空时执行 `docker compose down -v`。
- 启用内置 demo 搜索：`docker compose --profile demo up -d --build`。`demo-search` 暴露 7801，网关默认 `SEARCH_ADAPTER=demo` 且 `DEMO_SEARCH_URL=http://demo-search:7801`。接入真实引擎时设置 `SEARCH_ADAPTER=rest_json` / `elasticsearch` / `opensearch` 及 `SEARCH_BASE_URL`、`SEARCH_INDEX` 等网关环境变量。
- 使用 PostgreSQL：在 `.env` 设置 `VERQUA_PG_URL=postgres://user:pass@host:5432/verqua`（优先于 SQLite），随后 `docker compose up -d api`。默认 SQLite 文件路径由 `VERQUA_SQLITE_PATH` 控制并位于持久化卷内。
- 网关访问控制面 API 需带 `delivery:read`、`experiments:read`、`experiments:write`、`cases:ingest` 权限的 API Token。首次启动后可在控制台「系统设置 → API Token」或 `POST /api/platform/api-tokens` 创建，将同一个 Token 填入 `.env` 的 `RULEPILOT_DELIVERY_TOKEN`、`TRAFFICLAB_TOKEN`、`CASELOOP_INGEST_TOKEN`，再执行 `docker compose restart gateway`（未配置前网关仍启动并 fail-open）。
- 单独构建各 target：

  ```bash
  docker build -t verqua-gateway .                          # 默认 target=gateway
  docker build --target api -t verqua-api .
  docker build --target web -t verqua-web .
  docker build --target demo-search -t verqua-demo-search .
  ```

- 仅以环境变量运行默认网关镜像（Linux 上请将 `host.docker.internal` 替换为宿主机可达地址或 Compose 服务名）：

  ```bash
  docker run --rm -p 8787:8787 \
    -e GATEWAY_INTERNAL_TOKEN=change-me \
    -e SEARCH_ADAPTER=demo -e DEMO_SEARCH_URL=http://host.docker.internal:7801 \
    -e RULEPILOT_BASE_URL=http://host.docker.internal:8790 \
    -e RULEPILOT_DELIVERY_TOKEN=... \
    -e TRAFFICLAB_BASE_URL=http://host.docker.internal:8790 \
    -e TRAFFICLAB_TOKEN=... \
    -e CASELOOP_BASE_URL=http://host.docker.internal:8790 \
    -e CASELOOP_INGEST_TOKEN=... \
    verqua-gateway
  ```

- 静态校验（无需 Docker daemon）：`pnpm check:selfhost` 会解析 `docker-compose.yml` 与 `.env.example`，校验 Dockerfile 各 target/`COPY --from` 引用、Compose 服务/构建 target/命名卷/`demo` profile/环境变量以及 Nginx 反代模板；真实 `docker build` / `docker compose config` 仍需在安装 Docker 的环境执行。
- `examples/ruleset-only.yaml`、`examples/trafficlab-only.yaml` 可按需只启用部分集成；生产环境请显式提供 `VERQUA_SESSION_SECRET`、`VERQUA_ENCRYPTION_KEY` 等密钥，不要使用开发默认值。

## Cloudflare Workers 演示部署

`apps/api/wrangler.jsonc` 定义名为 `verqua` 的 Worker：同时托管 `apps/web/dist` 静态资源、`/api/*` 与 `/v1/*` API、`/ranking/*` 演示排序协议，并绑定 D1 数据库 `verqua`。默认访问地址为 `https://verqua.wangzixin1113.workers.dev`（项目名与 URL 均不含 `demo`）。

```bash
# VERQUA_PUBLIC_URL 用于写入种子 ranking endpoint 地址，需与 Worker 公网地址一致
VERQUA_PUBLIC_URL=https://verqua.wangzixin1113.workers.dev pnpm deploy:cloudflare
```

- 部署脚本（`scripts/deploy-cloudflare.mjs`）依次执行：构建 `@verqua/api` 依赖图与 Web 静态产物 → 通过 `apps/api/scripts/export-cloudflare-seed.mjs` 导出「迁移 + 73 张表/11,871 行种子数据」SQL 并校验行数 → 按 chunk 通过 `wrangler d1 execute --remote --file` 灌入 D1 → 校验/上传 Worker 密钥（`VERQUA_SESSION_SECRET`、`VERQUA_ENCRYPTION_KEY`，缺失时通过环境变量提供）→ `wrangler deploy` → 对首页、登录、`/api/platform/auth/me`、`/api/overview` 与 `/ranking/*` 做 smoke test。
- Worker 入口为 `apps/api/src/cloudflare.ts`；`VERQUA_RUN_MIGRATIONS=false` 让 Worker 跳过冷启动迁移，避免 D1 单次调用查询额度不足。种子连接器使用 in-process demo 搜索引擎，无需单独运行 `demo-search` 服务。
- **Demo 密码算力**：免费 Workers 单请求 CPU 预算只有 10ms，120,000 次 PBKDF2 会触发超时。种子账号密码哈希使用 `DEMO_PASSWORD_HASH_ITERATIONS = 1000`（`pbkdf2$sha256$1000$...`，`verifyPassword` 按存储的迭代数校验），`wrangler.jsonc` 同时设置 `VERQUA_DEMO_MODE=true`，让演示环境内的改密/新建成员等运行时哈希也走同一低成本档位；本地/自托管未设置该变量时仍为 120,000 次。
- Demo 账号不变：租户 `demo`，`admin@verqua.dev / verqua123`（owner）等。

## 更多验证命令

```bash
pnpm test                                   # 全 workspace 单元/集成测试
pnpm typecheck                              # 全包类型检查
pnpm --filter @verqua/web build             # 构建 Web 控制台静态产物
pnpm check:selfhost                         # 校验 Dockerfile/Compose/.env.example/Nginx 自托管资产
pnpm deploy:cloudflare                      # 部署 Cloudflare Worker verqua（D1 种子 + 静态资源 + smoke）
pnpm test:e2e                               # demo-search + gateway smoke
pnpm test:e2e:fullstack                     # demo-search + API + gateway 真实 HTTP 闭环
```
