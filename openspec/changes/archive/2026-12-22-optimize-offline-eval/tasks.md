# Tasks: `optimize-offline-eval`

- [x] Step 0: Create feature branch and OpenSpec change artifacts
- [x] Step 1: Update dual-dialect schemas & migrations (`@verqua/platform` + `@verqua/eval`) and pass `pnpm build:pg`
- [x] Step 2: Implement `@verqua/eval` backend features (TDD): QC config, query library, sampling, round reuse/start/enrichment, standard bank & calibration fix, exam/mixing/breaker/workbenches, QC summary & symptom tags
- [x] Step 3: Wire regression gate auto-SERP replay (`@verqua/eval` + `apps/api`) and enrich demo seed
- [x] Step 4: Update web API types/client, navigation, router, and `zh-CN` locale copy
- [x] Step 5: Build/upgrade web eval components, wizards, and workbench pages (+ Query Set selector in `RulesReleasesPage.vue`)
- [x] Step 6: Update & add unit/API/web tests, run all gates (`build:pg`, `typecheck`, `build`, `web build`, `test`, `test:e2e:fullstack`), and sync docs
