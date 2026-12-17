# Tasks

## 1. API Types, Client & Project Store

- [x] 1.1 Add `SearchProject`, `CreateProjectInput`, `UpdateProjectInput` types and `platformApi.*Projects` + `project_id`/`source_mode`/`env` params in `apps/web/src/api/types.ts` and `apps/web/src/api/client.ts`
- [x] 1.2 Implement `useProjectStore` in `apps/web/src/stores/project.ts` with `localStorage` persistence, `?project=<slug>` deep-link, and default project fallback; update `apps/web/src/test/helpers.ts` `defaultMockHandler`

## 2. Top-Bar Project Switcher, Navigation & Admin Projects

- [x] 2.1 Add `zh-CN.ts` copy for project switcher, `/admin/projects`, `/eval/settings`, connector round mode, and two-tier blocklist scope; register `/admin/projects` and `/eval/settings` in `navigation.ts` and `router.ts`
- [x] 2.2 Render `[data-test="project-switcher"]` in `AppLayout.vue` (with org-level badge on `/admin/*`) and implement `apps/web/src/pages/admin/AdminProjectsPage.vue`

## 3. Project-Scoped Pages, Connector & Blocklist UI

- [x] 3.1 Update `OverviewPage.vue` (`overview-scope-toggle` + `activeProjectId` reload) and `RoundCreateWizard.vue` (`source_mode: "connector" | "manual"`, `env`, `top_k`)
- [x] 3.2 Update `RulesSandboxPage.vue` (`project_id`, `env`, `sandbox-connector-badge`), `RulesBlocklistPage.vue` (two-tier `project` vs `org` scope), and `Cases`/`Rules`/`Experiments`/`Autopilot` pages to pass & watch `activeProjectId`

## 4. Tests & Final Verification

- [x] 4.1 Add `apps/web/src/project-switcher.test.ts` covering `useProjectStore`, top-bar switcher, `/admin/projects` CRUD, `RulesSandboxPage` connector indicator, and `RulesBlocklistPage` two-tier scope
- [x] 4.2 Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web build`, and `pnpm test` across the full repo; update `AGENTS.md` and `openspec/specs/verqua-architecture.md`
