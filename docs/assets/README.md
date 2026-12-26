# Visual Preview Assets

This directory holds brand assets and screenshots referenced by the root [`README.md`](../../README.md) and [`README.zh-CN.md`](../../README.zh-CN.md).

## Brand Assets

| Filename | Description |
| :--- | :--- |
| `verqua-logo.svg` | Light/dark adaptive wordmark + icon lockup (`prefers-color-scheme`), used in the bilingual README headers. |
| `verqua-mark.svg` | Square icon mark (`128×128` viewBox) for avatars, docs, and favicon derivation. |

## Reserved Screenshot Slots

Capture at **1440×900** (or 2× Retina `2880×1800`) in **Light mode** using seeded `demo` tenant data:

| Filename | Console Route | What to Show |
| :--- | :--- | :--- |
| `hero-overview.png` | `/overview` | Command Center overview showing windowed health metrics, single action center, 5-stage governance funnel, and active experiments. |
| `eval-workbench.png` | `/eval/rounds` or `/eval/gates/:id` | Offline evaluation round or regression gate detail with baseline/candidate NDCG delta and SERP diff. |
| `rules-sandbox.png` | `/rules/sandbox` | Rules & pipeline sandbox showing structured Before/After SERP diff (`↑/↓`, `NEW`, `BLOCKED`, matched rules). |
| `experiments-ai-answer.png` | `/experiments/list` or `/rules/ai-answers` | Online A/B experiment report with confidence intervals/guardrails or Search AI Answer quality workbench. |

Once screenshots are placed in this directory, uncomment the image embeds in `README.md` and `README.zh-CN.md`.
