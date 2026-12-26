# @verqua/gateway

零侵入 HTTP Search Proxy（Data Plane）：在客户搜索引擎之上执行 RulePilot 规则、TrafficLab 分流与标准埋点、CaseLoop 零结果回流，并提供统一健康检查。支持 Node 22 与 Cloudflare Workers 双运行时，二者共享同一 `createApp()` 请求处理逻辑与响应契约。核心入口为 `POST /v1/search`，内部失效入口为 `POST /internal/cache/invalidate`。

## 端点

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `POST` | `/v1/search` | 标准 `SearchRequest`，返回最终 `items[]` 与完整 `meta`（含 `trace_id`、`query_hash`、`ruleset_version`、`blocklist_version`、`policy_blocked`、`applied_rules_count`、`warnings`、`took_ms`） |
| `POST` | `/v1/suggest` | 低延迟搜索补全（内置词库/拼音/热度或外部 HTTP 接管） |
| `POST` | `/v1/ai-answer` | 搜索顶部 AI 回答（JSON 响应） |
| `POST` | `/v1/ai-answer/stream` | 搜索顶部 AI 回答（SSE 流式响应） |
| `POST` | `/v1/events/click` | 点击事件，服务端注入 TrafficLab Token 后异步转发 |
| `POST` | `/v1/events/conversion` | 转化事件，同上 |
| `POST` | `/v1/projects/:projectSlug/*` | 项目级路径别名（支持 `search`、`suggest`、`ai-answer`、`ai-answer/stream`、`events/click`、`events/conversion`） |
| `POST` | `/internal/cache/invalidate` | RulePilot 黑名单主动失效，`Authorization: Bearer <internalToken>`，幂等（亦支持 `/internal/projects/:projectSlug/{blocklist,cache}/invalidate`） |
| `GET` | `/healthz` | 进程存活（恒 `200`） |
| `GET` | `/readyz` | 就绪检查 + `config_version` / `ruleset_version` / `blocklist_version`；适配器不可用时 `503` |

### Search API Key 鉴权

网关支持项目级 Search API Key（前缀 `vq_live_`，SHA-256 哈希，scope 为 `search | suggest | ai_answer | events`）：

- 由控制面 `GET /v1/platform/delivery/search-keys/active` 动态下发（ETag 缓存 + 静态密钥回退）；
- 在 `server.authMode` 中配置 `none` / `optional` / `required`；
- 按 `project_slug` 与 scope 校验请求，控制面不可达时保持 Fail-Open。
- 控制台 `/admin/gateways` 提供完整接入说明、Search API Key 管理、cURL/TS/Python 片段与在线试搜。

搜索请求头 `x-searchlab-trace-id` 可选，缺失时生成 UUID v7，并在响应头与 `meta.trace_id` 回显。上游搜索超时映射 `504`，其他上游失败映射 `502`，均返回结构化错误体；姐妹服务不可达时搜索继续返回 `200`（Fail-Open）。

## 配置

加载优先级：**默认值 → YAML 文件 → 环境变量**。`trafficlab` / `rulepilot` / `caseloop` 三个块全部可选，任意子集均可启动。YAML 中的 `${VAR}` 会从环境变量展开；启动日志仅打印脱敏后的配置与生效来源。

```yaml
adapter:
  type: demo            # demo | rest_json | elasticsearch | opensearch
  mode: http            # demo only: in-process | http
  baseUrl: http://127.0.0.1:7801
rulepilot:
  baseUrl: https://rulepilot.example.com
  deliveryToken: ${RULEPILOT_DELIVERY_TOKEN}
  defaultRulesetSlug: main
trafficlab:
  baseUrl: https://trafficlab.example.com
  token: ${TRAFFICLAB_TOKEN}
  layerId: search
caseloop:
  baseUrl: https://caseloop.example.com
  ingestToken: ${CASELOOP_INGEST_TOKEN}
  zeroResultSampleRate: 1
server:
  port: 8787
  host: 0.0.0.0
  internalToken: ${GATEWAY_INTERNAL_TOKEN}
  allowOverrideRulesetVersion: false   # 生产默认关闭；内部请求可用 x-searchlab-internal-token 临时开启
```

常用环境变量：

| 变量 | 用途 |
| :--- | :--- |
| `GATEWAY_CONFIG` / `GATEWAY_CONFIG_FILE` | Node 入口 YAML 路径 |
| `GATEWAY_PORT` / `PORT`、`GATEWAY_HOST` | 监听地址 |
| `GATEWAY_INTERNAL_TOKEN` / `INTERNAL_TOKEN` | 内部失效接口令牌（必填） |
| `DEMO_SEARCH_URL` | 将 demo 适配器切到 HTTP 模式 |
| `SEARCH_ADAPTER`、`SEARCH_BASE_URL`、`SEARCH_INDEX`、`SEARCH_API_KEY` | 适配器覆盖 |
| `RULEPILOT_BASE_URL`、`RULEPILOT_DELIVERY_TOKEN`、`RULEPILOT_RULESET_ID` | RulePilot Delivery |
| `TRAFFICLAB_BASE_URL`、`TRAFFICLAB_TOKEN`、`TRAFFICLAB_LAYER_ID` | TrafficLab 分流与埋点 |
| `CASELOOP_BASE_URL`、`CASELOOP_INGEST_TOKEN` | CaseLoop 零结果回流 |

三套可直接复制的模板见仓库 [`examples/`](../../examples/)：`ruleset-only.yaml`、`trafficlab-only.yaml`、`full-stack.yaml`。

## Node 22 启动

```bash
pnpm build
GATEWAY_CONFIG=examples/full-stack.yaml \
RULEPILOT_BASE_URL=https://rulepilot.example.com \
RULEPILOT_DELIVERY_TOKEN=... \
TRAFFICLAB_BASE_URL=https://trafficlab.example.com \
TRAFFICLAB_TOKEN=... \
CASELOOP_BASE_URL=https://caseloop.example.com \
CASELOOP_INGEST_TOKEN=... \
GATEWAY_INTERNAL_TOKEN=... \
node apps/gateway/dist/cli.js
```

Node 入口用 `createWaitUntilShim()` 实现 `ctx.waitUntil` 等价后台队列，关闭时先停止服务再 `drain()` 未完成的埋点上报。

最小本地示例（仓库根目录）：

```bash
GATEWAY_INTERNAL_TOKEN=dev-internal-token DEMO_SEARCH_URL=http://127.0.0.1:7801 \
  node apps/gateway/dist/cli.js
```

## Cloudflare Workers

`src/worker.ts` 默认导出 `fetch(request, env, ctx)`，配置来自 `GATEWAY_CONFIG_JSON` / `GATEWAY_CONFIG_YAML` 与同名环境变量绑定。异步曝光、零结果与用户事件统一走 `ctx.waitUntil`；Workers 运行时不启动后台轮询定时器，TrafficLab 配置在首个请求惰性拉取。

```ts
// worker entry
import gateway from "@verqua/gateway/worker";

export default gateway;
```

## Docker

```bash
docker build -t verqua-gateway .
docker run --rm -p 8787:8787 \
  -e GATEWAY_CONFIG=/app/examples/ruleset-only.yaml \
  -e GATEWAY_INTERNAL_TOKEN=... \
  -e RULEPILOT_BASE_URL=... -e RULEPILOT_DELIVERY_TOKEN=... \
  verqua-gateway
```

## 验证

```bash
pnpm test                 # 全量单元 / 集成 / 黄金向量
pnpm typecheck            # tsc -b + 测试源码类型检查
pnpm build                # Node 与 Workers 双入口构建
pnpm test:e2e             # 启动 demo-search + gateway + 本地控制面 mock 的端到端 Smoke
```

Smoke 覆盖：`iphone16pro` 同义词/配件沉底、`防晒冰袖男` 零结果改写召回、`违禁测试词` 黑名单短路、黑名单压过 `pin`、`zero_result` / `click` 异步埋点、`POST /internal/cache/invalidate` 幂等与 `readyz` 三版本字段。
