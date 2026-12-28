# Verqua Documentation

Documentation is organized into active user/operator guides, visual assets, and historical design archives.

## User & Operator Guides (`docs/guides/`)

| Guide | Audience | Summary |
| :--- | :--- | :--- |
| [Self-Hosting & Deployment](./guides/self-hosting.md) | Operators | Docker multi-target images, Compose, PostgreSQL, full env-var reference, Cloudflare Workers + D1, and verification commands. |
| [Architecture Overview](./guides/architecture.md) | Engineers | Monorepo topology, pure-TS multi-runtime core, dual-dialect DB (SQLite/D1 + PG), closed-loop data flow, RBAC & approval model. |
| [Connectors, SDK & Gateway](./guides/connectors-and-sdk.md) | Integrators | Search engine connectors, LLM providers & fallback, Apache-2.0 `@verqua/sdk` telemetry, gateway endpoints, CLI & MCP. |
| [Demo Walkthrough](./guides/demo-walkthrough.md) | Evaluators | 4 seeded demo accounts, `demo-v2` 396-item catalog, dual-review & production approval walkthrough, account self-service, i18n. |
| [Search Personalization](./guides/personalization.md) | Integrators & Operators | `UserContext` profile contract, three-tier profile providers with fail-open, telemetry lightweight profiles, builtin reranker, relevance floor and multi-persona sandbox. |

## Visual Preview Assets (`docs/assets/`)

- [Brand Assets & Screenshot Spec](./assets/README.md)

## Backlog & Historical Archive

- [Product Backlog](./backlog.md) — governance principles and backlog tracking.
- [Completed Requirements Archive (`docs/archive/`)](./archive/README.md) — historical requirement documents kept for traceability. Current behavior is always defined by the source code, tests, and [`docs/guides/architecture.md`](./guides/architecture.md).

## Root-Level Reference Docs

- [`README.md`](../README.md) (default, Simplified Chinese) / [`README.en.md`](../README.en.md) (English) — bilingual project overview and 3-minute quick start.
- [`DESIGN.md`](../DESIGN.md) — Verqua Design System tokens and global UX standards.
- [`SECURITY.md`](../SECURITY.md) — private vulnerability reporting policy.
- [`AGENTS.md`](../AGENTS.md) — engineering constraints and repository conventions for AI-assisted development.
