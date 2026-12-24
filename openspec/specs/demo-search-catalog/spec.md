# demo-search-catalog Specification

## Purpose

Defines the deterministic `demo-v2` product catalog, structured shop metadata, featured SKU helpers and seven reproducible raw badcase families used by the demo search engine and API demo seed.

## Requirements

### Requirement: Demo catalog v2 size and category coverage
`@verqua/demo-search` MUST ship a deterministic, immutable `demo-v2` catalog of 396 products covering `手机 / 配件 / 服饰 / 美妆 / 数码 / 家电 / 户外 / 家居 / 运动 / 食品 / 母婴 / 箱包 / 违禁测试类目`, preserving existing item ids for retained `demo-v1` rows and standard product fields.

#### Scenario: Catalog version and coverage
- **WHEN** a caller reads `DEMO_CATALOG_VERSION`, `getDemoCatalog()` or engine `stats()`
- **THEN** the version is `demo-v2`, the total is 396, all 13 categories exist, item ids are unique and each product remains frozen with shop metadata attributes.

### Requirement: Structured shop metadata
Every product MUST expose `shop_id` and `attributes.shop_name` / `attributes.shop_type` distinguishing `official_flagship`, `third_party` and the violation test shop `shop_violation_test`; flagship products MUST be retrievable by representative store queries (`苹果官方旗舰店`, `索尼旗舰店`, `德龙官方店`, `蕉下防晒旗舰店`, `官方旗舰店`, `运动鞋专营店`).

#### Scenario: Shop queries recall real products
- **WHEN** the demo engine searches each representative store query
- **THEN** it returns at least one real catalog item, and Apple/Sony/Delonghi/Banxia flagship results carry `shop_type=official_flagship`.

### Requirement: Seven planted badcase families
The raw demo engine MUST reproduce seven planted badcase families covering all seven rule types without hand-coded query special cases.

#### Scenario: Raw badcase behavior
- **WHEN** each badcase query runs against a fresh `createDemoSearchEngine()`
- **THEN** `iphone16pro` top 3 are phone cases with the phone at rank 4+, `防晒冰袖男` returns zero results, `主动降噪耳机` returns at most two while 10+ wireless noise-cancelling headphones are recalled by 无线降噪耳机, `Delonghi咖啡机`/`飞利浦全自动咖啡机` return zero raw results, `机械键盘`/`户外露营灯`/`儿童防晒衣` place interference items ahead of main products, `高仿耳机`/`低价蓝牙耳机` recall two `shop_violation_test` fakes, and `违禁测试词` returns two violation-category items.
- **WHEN** the catalog is used with rules/blocklists
- **THEN** synonym/bury, rewrite, fallback, boost, pin, block and global blocklist interventions produce the intended before/after behavior.

### Requirement: Featured SKU helpers
`@verqua/demo-search` MUST export stable SKU constants/helpers for featured demo products (iPhone 16 Pro, sun sleeve, kids sun jacket, mechanical keyboard hero, noise-cancelling headphone hero, camping light, Delonghi/Philips coffee machines, violation/fake SKUs) so API seeds never invent nonexistent ids.

#### Scenario: Seed references resolve
- **WHEN** `DEMO_SKUS` is imported by `apps/api`
- **THEN** every exported item id exists in `getDemoCatalog()`, and tests verify all seeded item references resolve to catalog ids.
