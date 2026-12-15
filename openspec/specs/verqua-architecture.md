# Verqua Architecture Baseline

> Status: Wave 0 baseline (2026-12-15). This spec is the living source of truth for
> the 5-in-1 monorepo boundaries, table namespaces, internal event bus and
> tenant-level module switches. Update it whenever those contracts change.

## 1. 5-in-1 Product Boundaries

Verqua merges five independent SearchLab repositories into one monorepo while
keeping their domain boundaries explicit.

| Verqua module | Origin project | Package(s) | Responsibility |
| --- | --- | --- | --- |
| `eval` | QueryJudge | `packages/eval`, `apps/web`, `apps/api` | Offline relevance evaluation, human labeling, QA sampling, LLM pre-labeling/calibration, regression gates (`gate_runs`) and acceptance. |
| `cases` | CaseLoop | `packages/cases` | Badcase collection, triage, ownership and lifecycle governance. |
| `rules` | RulePilot | `packages/rules` | Rule generation, compilation, sandbox replay and versioned delivery. |
| `experiments` | TrafficLab | `packages/experiments` | Online experiment configuration, assignment, telemetry and traffic analysis. |
| Data plane | SearchGateway | `packages/runtime`, `packages/adapters`, `packages/demo-search`, `apps/gateway` | Deterministic runtime kernel, search-engine adapters, demo search engine, and zero-intrusion online search takeover gateway (Node 22 + Cloudflare Workers). |

### Shared & Platform foundation

- `packages/shared` (`@verqua/shared`): cross-module contracts, shared types and schema primitives.
- `packages/platform` (`@verqua/platform`): tenants, auth, projects, tenant module switches, internal event bus, dual-dialect database schema (`drizzle/` for SQLite/D1, `drizzle-pg/` for PostgreSQL) and migrations.
- `packages/sdk`, `packages/cli`, `packages/mcp`: public clients and automation surfaces over the Verqua API.

### Cross-boundary rules

- Business modules must not reach into each other's internals; cross-module integration
  happens through `@verqua/shared` contracts or the internal event bus.
- The gateway/data plane may consume compiled rulesets and experiment assignment
  configs, but must not store business data or bypass module switches.
- UI inherits QueryJudge's approach: pure `ui-kit` primitives only (no Element Plus).
  Navigation is a top Nav for module switching plus a left Sidebar for module pages.
- No legacy data migration. The baseline schema starts fresh at migration `0001_init`;
  demo data is planned separately.

## 2. Database Dialects and Table Namespaces

Both SQLite / Cloudflare D1 and PostgreSQL are first-class dialects, inheriting
QueryJudge's `drizzle/` + `drizzle-pg/` layout and `pnpm build:pg` validation gate.

| Namespace | Owner | Examples |
| --- | --- | --- |
| `eval_*` | `eval` module | `eval_projects`, `eval_queries`, `eval_rounds`, `eval_gate_runs` |
| `case_*` | `cases` module | `case_items`, `case_events` |
| `rule_*` | `rules` module | `rule_sets`, `rule_versions`, `rule_replays` |
| `exp_*` | `experiments` module | `exp_experiments`, `exp_variants`, `exp_events` |
| No prefix | Platform | `tenants`, `users`, `sessions`, `projects`, `tenant_modules`, `webhooks`, `event_outbox` |

Conventions:

- Domain tables always carry their module prefix (`eval_*`, `case_*`, `rule_*`, `exp_*`);
  only platform-owned tables are unprefixed.
- Table names use `snake_case` and plural nouns.
- Both dialects stay structurally equivalent; cross-dialect type checks and migration
  validation are enforced by `pnpm build:pg`.
- Baseline migration is `0001_init`; no historical data backfill is required.

## 3. Internal Event Bus Contract

The internal event bus decouples modules without direct package coupling.

### Envelope

Every event uses a stable envelope:

```ts
type VerquaEventEnvelope<T = unknown> = {
  id: string;              // unique event id (idempotency key)
  type: string;            // "<module>.<aggregate>.<action>"
  tenantId: string;        // tenant scope
  projectId?: string;      // optional project scope
  occurredAt: string;      // ISO-8601 timestamp
  source: string;          // producer package/route
  payload: T;              // module-owned payload
};
```

### Naming and routing rules

- Event type format: `<module>.<aggregate>.<action>`, e.g. `eval.gate.completed`,
  `cases.item.created`, `rules.ruleset.published`, `experiments.assignment.updated`.
- Module-owned events must be delivered only when the target module is enabled for
  the tenant (`enabled_modules` check at publish and consume time).
- Platform events (e.g. `platform.tenant.updated`) may be observed by any enabled module.
- Delivery is at-least-once with idempotent consumers keyed by `envelope.id`.
- Consumer failures must be isolated (no rollback of the producer transaction); use the
  platform outbox for durable retries.

## 4. Tenant-level Module Switches

Each tenant carries an explicit module enablement set:

```ts
type ModuleKey = "eval" | "cases" | "rules" | "experiments";
type EnabledModules = ModuleKey[];
```

`enabled_modules` is enforced consistently in four layers:

1. **Top Nav**: only enabled modules appear in the top-level navigation.
2. **Frontend route guard**: navigating to a disabled module route is blocked/redirected
   to an enabled module or an access-denied state.
3. **Backend API middleware**: API routes owned by a disabled module reject requests
   with a deterministic error (`module_disabled`) before handler execution.
4. **Internal event bus**: events targeting a disabled module are not dispatched to its
   consumers; enabling the module later does not replay skipped historical events.

Gateway/data-plane capabilities are platform infrastructure and are not part of
`enabled_modules`. Module switches must be evaluated per tenant, never per user session
cache that could leak across tenants.

## 5. UI Navigation Baseline

- **Top Nav**: module switcher (one entry per enabled module) plus global tenant/project
  controls.
- **Left Sidebar**: secondary pages scoped to the active module.
- UI building blocks come from `ui-kit` primitives; no Element Plus dependency.
