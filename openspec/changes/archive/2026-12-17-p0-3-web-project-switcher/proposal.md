# Proposal: Web Global Project Switcher & Project-Scoped Console (`p0-3-web-project-switcher`)

## Why
With system-level `projects`, `ProjectAdapterResolver`, and multi-project APIs in place from `p0-1` and `p0-2`, the `@verqua/web` console still lacks a global Search Project context, an Admin Projects management page, connector-mode Eval round creation, sandbox engine indicators, and two-tier blocklist scope controls.

## What Changes
1. Add `SearchProject` DTO & `platformApi.*Projects` methods plus `project_id` / `source_mode` / `env` support in `apps/web/src/api/{types,client}.ts`.
2. Add `useProjectStore` (`apps/web/src/stores/project.ts`) with `localStorage` persistence and `?project=<slug>` deep-link support, plus a top-bar Project Switcher in `AppLayout.vue`.
3. Add `/admin/projects` (`AdminProjectsPage.vue`) for creating, editing, binding connectors, and setting default Search Projects, and `/eval/settings` alias for per-project Eval configuration.
4. Scope Overview (with "current project / all projects" toggle), Eval `RoundCreateWizard` (with `source_mode: "connector" | "manual"`), Cases, Rules (sandbox `env` + connector indicator, two-tier blocklist scope toggle), and Experiments pages to `activeProjectId`.
5. Add unit/flow tests in `apps/web/src/project-switcher.test.ts` and verify `pnpm --filter @verqua/web test`, `typecheck`, and `build`.
