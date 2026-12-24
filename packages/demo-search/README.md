# @verqua/demo-search

零依赖的内置演示搜索引擎：固定版本数据集（`demo-v2`，396 条真实感商品）+ 七类可复现 Badcase + HTTP 服务与进程内引擎。用于 5 分钟内观察「原始检索 → 规则干预」的完整链路，不依赖任何外部数据库或搜索服务；同时是 `apps/api` Demo Seed 的唯一商品事实源。

## 数据集

- 版本：`DEMO_CATALOG_VERSION = "demo-v2"`（数据表在 `src/catalog.ts`，完全确定性生成，重启结果一致）。
- 规模与类目（396）：手机 24、配件 72、服饰 64、美妆 48、数码 42、家电 32、户外 26、家居 24、运动 20、食品 16、母婴 14、箱包 10、违禁测试类目 4。
- 店铺元数据：每个商品包含 `shop_id` 与 `attributes.shop_name` / `attributes.shop_type`（`official_flagship` 官方旗舰店 / `third_party` 第三方专营店），违规测试店为 `shop_violation_test`；官方旗舰店商品自动带上店铺别名关键词，支持「苹果官方旗舰店」「索尼旗舰店」「德龙官方店」「蕉下防晒旗舰店」「官方旗舰店」「运动鞋专营店」等商家直达查询。
- 字段：`item_id`、`title`、`category`、`brand`、`shop_id`、`price`、`image_url`、`attributes`、`keywords`、`rank_weight`。
- 排序：`score` 降序 → `rank_weight` 降序 → `item_id` 升序，同分同权重时仍稳定可复现。
- 常用演示 SKU 常量：`DEMO_SKUS`（iPhone 16 Pro、冰袖、儿童防晒衣、机械键盘主品与键帽/清洁刷干扰项、索尼无线降噪耳机、德龙/飞利浦咖啡机、露营灯、人造违规 SKU 等），以及 `getDemoProduct` / `findDemoProductsByKeyword` 查询辅助方法。

### 七类植入 Badcase

| 编号 | Badcase | 复现查询 | 预期原始行为 | 规则干预后 |
| :--- | :--- | :--- | :--- | :--- |
| BC-1 | 关键词堆砌 / 配件压主品 | `iphone16pro` | Top 3 全为「适用 iPhone16 Pro 手机壳」等配件；手机本体排在 4 名之后 | `synonym`（iphone16pro ↔ iphone 16 pro）+ `bury`（配件 ×0.2）后手机进入 Top 1–3 |
| BC-2 | 连续长尾短语零结果 | `防晒冰袖男` | `total: 0`、`items: []` | `rewrite` 为 `冰袖 男士 防晒` 后召回 6 条服饰类男士防晒冰袖 |
| BC-3 | 口语化同义词缺失 | `主动降噪耳机` / `降噪豆` | 主动降噪耳机 0 条，降噪豆仅 1 条 | `synonym`（降噪耳机 / 主动降噪耳机 / 无线降噪耳机 / 降噪豆）后召回 10+ 条耳机 |
| BC-4 | 品牌别名缺失零结果 | `Delonghi咖啡机` / `飞利浦全自动咖啡机` | 原始均为 0 条 | `fallback`（`min_results: 3`、`fallback_query: "咖啡机"`）保底召回热销咖啡机 |
| BC-5 | 类目排序偏差 / 配件占首屏 | `机械键盘` / `户外露营灯` / `儿童防晒衣` | 键帽清洁刷、帐篷配件、母婴防晒衣因关键词密度占首屏，目标主品在 4 名开外 | `boost` 目标类目 + `pin` 热销主品后主品回到头部 |
| BC-6 | 低质仿品 / 违规店铺混入 | `高仿耳机` / `低价蓝牙耳机` | 召回 2 条 `shop_violation_test` 低质仿品 SKU | `block`（按店铺 / items 屏蔽 `shop_violation_test`）后结果纯净 |
| BC-7 | 组织级与项目级全局黑名单 | `违禁测试词` / `测试刷单` | 原始返回 2 条 `违禁测试类目` 商品 | 黑名单命中后空结果 + `policy_blocked: true`；`pin` 被屏蔽 SKU 触发 `GLOBAL_BLOCKLIST_OVERRIDES_PIN` |

> 数据集刻意让 6 个手机壳商品在关键词字段堆积 `iphone16pro`，4 个键帽/清洁刷配件与非目标类目儿童防晒商品堆积高热词——这是线上常见的「关键词堆砌 + 同义词缺失 + 排序偏差」Badcase，而不是手写特判。

## 用法

### 1. 进程内直连（默认，零配置）

```ts
import { createDemoSearchEngine, DEMO_SKUS } from "@verqua/demo-search";
import { createDemoAdapter } from "@verqua/adapters";

const engine = createDemoSearchEngine();
const adapter = createDemoAdapter({ engine }); // 或 createDemoAdapter() 自动创建
const response = await adapter.search({ query: "iphone16pro", top_k: 3 });
console.log(DEMO_SKUS.phone16Pro);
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
# → 6 条「服饰」类男士防晒冰袖

# Badcase 7：原始引擎可召回敏感测试词
curl -s http://127.0.0.1:7801/v1/search \
  -H 'content-type: application/json' \
  -d '{"query":"违禁测试词"}'
# → 2 条「违禁测试类目」商品；接入全局黑名单后由 Gateway 返回空结果并标记 policy_blocked

# 数据集统计
curl -s http://127.0.0.1:7801/v1/stats
# → {"catalog_version":"demo-v2","total":396,"categories":[...]}
```

## 测试

```bash
pnpm test          # 含数据集、搜索、七类 Badcase、HTTP 服务与 Adapter 集成回归
```
