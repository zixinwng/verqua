# Visual Preview Assets

This directory holds brand assets and screenshots referenced by the root [`README.md`](../../README.md) (default Simplified Chinese) and [`README.en.md`](../../README.en.md) (English).

## Brand Assets

| Filename | Description |
| :--- | :--- |
| `verqua-logo.svg` | Light/dark adaptive wordmark + icon lockup (`prefers-color-scheme`), used in the bilingual README headers. |
| `verqua-mark.svg` | Square icon mark (`128×128` viewBox) for avatars, docs, and favicon derivation. |

## Console Screenshots

Captured from the local seeded `demo` tenant (`main-search` project, `admin@verqua.dev`) in **Light mode** (`verqua-theme=light`), in matching UI locales for each README:

- **English UI** (`verqua-locale=en-US`): stored directly in `docs/assets/` and embedded by `README.en.md`.
- **Simplified Chinese UI** (`verqua-locale=zh-CN`): stored in `docs/assets/zh-CN/` with the same basenames and embedded by `README.md` (the default Chinese README).
- **Viewport**: `1920px` CSS width (height framed per view below) with `deviceScaleFactor: 2` (2× Retina), producing `3840px`-wide PNGs.
- **Framing**: viewport captures aligned to complete card, list, or Markdown paragraph boundaries (no clipped cards, rows, or tables hidden behind the sticky assistant composer).
- Both READMEs embed the images as clickable full-resolution links.

### English UI (`docs/assets/`)

| Filename | Pixel Size | Console Route / Entry | What It Shows |
| :--- | :--- | :--- | :--- |
| `ai-assistant.png` | `3840×2866` | `/assistant` (quick prompt **Summarize urgent search issues**) | Default post-login home: user prompt, multi-round read-only tool trace badges, executive snapshot table, P0 guardrail breach analysis, and explicit human-only action boundary above the composer. |
| `hero-overview.png` | `3840×3720` | `/overview` | Windowed online health metrics, unified priority action center, 5-stage governance loop funnel, and running online experiments. |
| `eval-workbench.png` | `3840×2620` | `/eval/gates/gate_demo_v2_fail` | Failed regression gate with baseline `0.842` vs candidate `0.801` NDCG@10 (`-0.041`), threshold checks, regressed queries, and source reference. |
| `rules-sandbox.png` | `3840×3944` | `/rules/sandbox` with query `iphone16pro` (**Run Preview** clicked) | Before/After SERP diff showing `iphone16pro ↔ iphone 16 pro` synonym expansion, accessory category `×0.2` demotion, `↑6`/`↓2` rank deltas, and matched-rule tags. |
| `experiments-ai-answer.png` | `3840×2616` | `/experiments/exp_demo_rerank_guardrail` | A/B experiment report with 95% confidence intervals, p-values, zero-result guardrail breach (`Breached`), and `Roll Back` recommendation. (Search AI Answer quality workbench is available at `/rules/ai-answers`.) |

### Simplified Chinese UI (`docs/assets/zh-CN/`)

| Filename | Pixel Size | Console Route / Entry | What It Shows |
| :--- | :--- | :--- | :--- |
| `ai-assistant.png` | `3840×2314` | `/assistant` (快捷指令「梳理最紧急的搜索问题」) | 默认落地首页：中文提问、`已调用 7 个工具` 溯源条、P0 实验护栏 critical 与 P95 延迟劣化分析表格，底部为输入框。 |
| `hero-overview.png` | `3840×3560` | `/overview` | 线上搜索健康度、优先行动中心、五阶段搜索治理闭环漏斗与进行中的线上实验。 |
| `eval-workbench.png` | `3840×2620` | `/eval/gates/gate_demo_v2_fail` | 门禁未通过详情：基线 `0.842` vs 候选 `0.801` NDCG@10、阈值校验明细、回退查询与来源引用。 |
| `rules-sandbox.png` | `3840×3742` | `/rules/sandbox` 输入 `iphone16pro` 并点击「运行预览」 | 规则前/后完整 10 条 SERP 对比：双向同义词扩展、配件类目 `×0.2` 降权、`↑6`/`↓2` 排名变化与规则标签。 |
| `experiments-ai-answer.png` | `3840×2508` | `/experiments/exp_demo_rerank_guardrail` | 实验报告：95% 置信区间、p 值、零结果率硬护栏「触发」与「回滚」结论。 |

### Recapture Notes

1. Run `pnpm dev:fullstack`, sign in as `admin@verqua.dev` / `verqua123` (tenant `demo`), and select the `main-search` project.
2. Set `localStorage["verqua-locale"]` to `en-US` (for `docs/assets/`) or `zh-CN` (for `docs/assets/zh-CN/`), set `verqua-theme` to `light`, and reload.
3. Use a `1920px`-wide browser viewport at `2×` device pixel ratio and adjust height to the pixel size listed above (bottom edge on a clean card/paragraph boundary).
4. AI Assistant answers require a configured LLM provider (the demo leaves providers unconfigured by default). On `/assistant`, click the locale's built-in urgent-issues quick prompt and wait for streaming to finish; do not rely on hardcoded conversation IDs, as seeded/local databases generate their own.
