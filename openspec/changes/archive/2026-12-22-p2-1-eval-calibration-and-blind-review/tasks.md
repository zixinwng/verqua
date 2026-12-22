# Tasks

## 1. Gold Labels & LLM Calibration Backend (`@verqua/eval`)

- [x] 1.1 Implement Gold Labels CRUD (`packages/eval/src/gold-labels.ts`) and routes (`GET/POST/DELETE /projects/:id/gold-labels`)
- [x] 1.2 Implement LLM calibration runner (`packages/eval/src/calibration.ts`) computing Cohen's Kappa, ECE, confusion matrix, and routes (`POST/GET /projects/:id/calibrations`); add unit tests in `packages/eval/test/calibration.test.ts`

## 2. Blind Review & QC Arbitration Backend (`@verqua/eval`)

- [x] 2.1 Implement anonymized blind pair builder, blind vote recording, QC agreement summary, and arbitration submission (`packages/eval/src/blind-qc.ts` + routes in `routes.ts`); add unit tests in `packages/eval/test/blind-qc.test.ts`

## 3. Web Console (`@verqua/web`)

- [x] 3.1 Add Gold Label, Calibration, Blind Pair, and QC Summary types & API methods to `apps/web/src/api/{types,client}.ts`, add `zh-CN.ts` copy, and register `/eval/calibration` in `navigation.ts` and `router.ts`
- [x] 3.2 Implement `EvalCalibrationPage.vue` and add "盲评对比" & "质检仲裁" tabs to `EvalRoundDetailPage.vue`; add unit tests in `apps/web/src/eval-calibration.test.ts` and verify `pnpm --filter @verqua/web test`, `typecheck`, `build`, and `pnpm test`
