# @verqua/demo-search

零依赖的内置演示搜索引擎：固定版本数据集（`demo-v1`，214 条真实感商品）+ 三类经典 Badcase + HTTP 服务与进程内引擎。用于 5 分钟内观察「原始检索 → 规则干预」的完整链路，不依赖任何外部数据库或搜索服务。

## 数据集

- 版本：`DEMO_CATALOG_VERSION = "demo-v1"`（数据表在 `src/catalog.ts`，完全确定性生成，重启结果一致）。
- 类目：手机、配件、服饰、美妆、家居、食品、数码、运动、母婴、违禁测试类目。
- 字段：`item_id`、`title`、`category`、`brand`、`shop_id`、`price`、`image_url`、`attributes`、`keywords`。
- 排序：`score` 降序 → `rank_weight` 降序 → `item_id` 升序，同分同权重时仍稳定可复现。

### 植入的三类 Badcase

| Badcase | 复现方式 | 预期原始行为 | 规则干预后 |
| :--- | :--- | :--- | :--- |
| 同义词缺失 / 类目误召回 | 搜索 `iphone16pro` | Top 3 全为「适用 iPhone16 Pro 手机壳」等配件；手机本体排在第 4 名之后 | `synonym` 扩展 + 配件 `bury` 后手机进入 Top 3 |
| 零结果 | 搜索 `防晒冰袖男` | `total: 0`、`items: []`（数据集中没有该连续短语，而 `冰袖` / `防晒` 均有结果） | `rewrite` 为 `冰袖 男士 防晒` 后正常召回 |
| 全局黑名单 | 搜索 `违禁测试词` | 返回 2 个 `违禁测试类目` 测试商品 | 黑名单命中查询后空结果 + `policy_blocked: true`；`blocked_items` 压过 `pin` 并产生 `GLOBAL_BLOCKLIST_OVERRIDES_PIN` 告警 |

> 数据集刻意让 6 个手机壳商品在关键词字段堆积 `iphone16pro`，从而在原始引擎中压过手机本体——这就是线上常见的「关键词堆砌 + 同义词缺失」Badcase。

## 用法

### 1. 进程内直连（默认，零配置）

```ts
import { createDemoSearchEngine } from "@verqua/demo-search";
import { createDemoAdapter } from "@verqua/adapters";

const engine = createDemoSearchEngine();
const adapter = createDemoAdapter({ engine }); // 或 createDemoAdapter() 自动创建
const response = await adapter.search({ query: "iphone16pro", top_k: 3 });
```

### 2. 独立 HTTP 服务

```bash
pnpm build
pnpm --filter @verqua/demo-search start
# 或指定端口
DEMO_SEARCH_PORT=7811 pnpm --filter @verqua/demo-search start
```

默认监听 `http://127.0.0.1:7801`。

### 3. 一键演示（仓库根目录）

```bash
pnpm demo                      # 自动构建并按需拉起 demo-search；gateway 构建产物存在时一并拉起
DEMO_SEARCH_PORT=7811 pnpm demo
```

## HTTP API

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `POST` | `/v1/search` | body 为标准 `SearchRequest`，返回标准 `SearchResponse` |
| `POST` | `/v1/items` | body `{ "ids": ["sku_..."] }`，返回 `{ items: [] }`（缺失 ID 忽略） |
| `GET` | `/v1/items?ids=a,b` | 同上，便于 `curl` 调试 |
| `GET` | `/v1/stats` | 数据集版本、总条数与类目分布 |
| `GET` | `/healthz` | 健康检查（`status: "ok"`、`catalog_version`、`items`） |

## 演示命令与预期结果

```bash
# Badcase 1：Top 3 全是手机壳（配件）
curl -s http://127.0.0.1:7801/v1/search \
  -H 'content-type: application/json' \
  -d '{"query":"iphone16pro","top_k":3}'
# → total 更大，但前 3 条 category 均为「配件」，title 含「手机壳」

# Badcase 2：零结果
curl -s http://127.0.0.1:7801/v1/search \
  -H 'content-type: application/json' \
  -d '{"query":"防晒冰袖男"}'
# → {"total":0,"items":[],...}

# 同义词干预后可直接用空格分词命中
curl -s http://127.0.0.1:7801/v1/search \
  -H 'content-type: application/json' \
  -d '{"query":"冰袖 男士 防晒","top_k":3}'
# → 非空，category 为「服饰」

# Badcase 3：原始引擎可召回敏感测试词
curl -s http://127.0.0.1:7801/v1/search \
  -H 'content-type: application/json' \
  -d '{"query":"违禁测试词"}'
# → 2 条「违禁测试类目」商品；接入全局黑名单后由 Gateway 返回空结果并标记 policy_blocked

# 数据集统计
curl -s http://127.0.0.1:7801/v1/stats
# → {"catalog_version":"demo-v1","total":214,"categories":[...]}
```

## 测试

```bash
pnpm test          # 含数据集、搜索、Badcase、HTTP 服务与 Adapter 集成回归
```
