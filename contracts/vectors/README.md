# 黄金测试向量（Golden Vectors）

本目录是 Verqua 各模块（shared / runtime / adapters / gateway）共同的契约回归基线（继承自 SearchGateway 与 RulePilot 黄金向量）。所有向量均为确定性 JSON，由 `pnpm test` 自动加载并逐条断言；任一失败都会阻止合并。

## 文件结构

```json
{
  "vector_version": 1,
  "contract_version": "2.0.1",
  "cases": [
    { "id": "qh-01-case-trim-collapse", "description": "...", "input": {}, "expected": {} }
  ]
}
```

- `cases[]` 必须按 `id` 字典序稳定排序。
- `vector_version` 仅在期望值发生不兼容变更时递增；`contract_version` 对齐 `CONTRACTS.md`。
- 任一向量的期望值变更必须在变更记录中说明原因。

## 覆盖矩阵

| 文件 | 用例数 | 覆盖内容 |
| :--- | ---: | :--- |
| `query-hash.json` | 11 | 大小写、前后空白、内部连续空白、NFKC 全角、NBSP / 表意空格、空字符串、纯空白、组合音标、CJK 混合、Turkish dotted I |
| `bucketing.json` | 6 | `user / session / query / request` 四类分桶、固定 `unit_id/layer_id/salt`、`query_hash` 单位回退、`session_id` 回退 |
| `pipeline.json` | 8 | 8 步顺序全链路、敏感词短路、`rewrite` → `synonym`（含 `two_way`）、全局黑名单、`block`、`fallback`（inject / query）、`boost` / `bury`（multiply / demote）、`pin`（fetchByIds / 越界截断 / 黑名单压过 pin） |
| `stage-pipeline.json` | 6 | 可插拔阶段管线：多路召回合并去重、`rerank` 超时 fail-open、`ad_mix` 槽位与去重、规则 `conditions` 条件命中、缺失 hook 告警（`RULE_HOOK_OMITTED`）、`required` 召回失败的结构化错误 |
| `fail-open.json` | 8 | RulePilot 不可达 / 非法 JSON / 超时 / 缓存回退；TrafficLab 非法 JSON / 不可达 / 缓存回退；CaseLoop 不可达且失败静默 |

## 维护命令

```bash
# 重新生成 hash 与分桶向量（独立使用 node:crypto，可发现纯 TS SHA-256 漂移）
node scripts/generate-vectors.mjs

# 全量向量回归
pnpm test
```

`pipeline.json` 与 `fail-open.json` 为人工维护场景，不由脚本生成。
