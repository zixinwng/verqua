# Self-Hosting & Deployment Guide

This guide covers Docker Compose self-hosting, PostgreSQL persistence, environment variables, Cloudflare Workers + D1 demo deployment, and repository verification commands.

## 1. Docker Multi-Target Images

The root [`Dockerfile`](../../Dockerfile) builds four targets from one workspace definition:

| Target | Purpose | Port |
| :--- | :--- | :--- |
| `gateway` (default) | Runs `node apps/gateway/dist/cli.js` as non-root `node` user. `docker build .` without `--target` builds this image. | `8787` |
| `api` | Runs `node apps/api/dist/node.js`, binds `VERQUA_HOST=0.0.0.0`, defaults to `VERQUA_SQLITE_PATH=/app/data/verqua.sqlite` inside `/app/data` volume (auto-migrates + seeds demo tenant). Set `VERQUA_PG_URL` for PostgreSQL. | `8790` |
| `web` | Serves `@verqua/web` static build via Nginx with SPA history fallback and reverse-proxying `/api` and `/v1` to `${API_UPSTREAM}`. | `80` |
| `demo-search` | Optional `demo-v2` search engine (`docker compose --profile demo`). | `7801` |

## 2. Docker Compose Quick Start

```bash
cp .env.example .env
# Generate strong random values for production:
#   openssl rand -hex 32
# Replace VERQUA_SESSION_SECRET, VERQUA_ENCRYPTION_KEY, and GATEWAY_INTERNAL_TOKEN in .env
# Include built-in demo-v2 search engine (omit --profile demo if connecting your own engine)
docker compose --profile demo up -d --build
```

Default host URLs:
- Web console: `http://127.0.0.1:8080` (`VERQUA_WEB_PORT`)
- API server: `http://127.0.0.1:8790` (`VERQUA_API_PORT`)
- Gateway proxy: `http://127.0.0.1:8787` (`GATEWAY_PORT`)

### Persistence & Profiles
- **SQLite named volume**: API data is stored in `verqua-data` (`/app/data`). `docker compose down` preserves data; `docker compose down -v` removes it.
- **Built-in Demo Search**: Run `docker compose --profile demo up -d --build`. `demo-search` listens on `7801`; the gateway defaults to `SEARCH_ADAPTER=demo` and `DEMO_SEARCH_URL=http://demo-search:7801`. For real engines, set `SEARCH_ADAPTER=rest_json` / `elasticsearch` / `opensearch` along with `SEARCH_BASE_URL` and `SEARCH_INDEX`.
- **PostgreSQL**: Set `VERQUA_PG_URL=postgres://user:pass@host:5432/verqua` in `.env` (takes priority over SQLite) and run `docker compose up -d api`.
- **Gateway control-plane token**: Create an API token in **Admin → API Tokens** (or `POST /api/platform/api-tokens`) with scopes `delivery:read`, `experiments:read`, `experiments:write`, and `cases:ingest`. Set `RULEPILOT_DELIVERY_TOKEN`, `TRAFFICLAB_TOKEN`, and `CASELOOP_INGEST_TOKEN` in `.env`, then run `docker compose restart gateway`. Until configured, the gateway still starts and operates fail-open.

### Build Individual Targets

```bash
docker build -t verqua-gateway .                          # default target=gateway
docker build --target api -t verqua-api .
docker build --target web -t verqua-web .
docker build --target demo-search -t verqua-demo-search .
```

### Run Standalone Gateway Container

On Linux, replace `host.docker.internal` with a reachable host address or Compose service name:

```bash
docker run --rm -p 8787:8787 \
  -e GATEWAY_INTERNAL_TOKEN=change-me \
  -e SEARCH_ADAPTER=demo -e DEMO_SEARCH_URL=http://host.docker.internal:7801 \
  -e RULEPILOT_BASE_URL=http://host.docker.internal:8790 \
  -e RULEPILOT_DELIVERY_TOKEN=... \
  -e TRAFFICLAB_BASE_URL=http://host.docker.internal:8790 \
  -e TRAFFICLAB_TOKEN=... \
  -e CASELOOP_BASE_URL=http://host.docker.internal:8790 \
  -e CASELOOP_INGEST_TOKEN=... \
  verqua-gateway
```

Minimal YAML configuration templates (`examples/ruleset-only.yaml`, `examples/trafficlab-only.yaml`, `examples/full-stack.yaml`) let you enable only the integrations you need.

## 3. Static Asset Validation (No Docker Daemon Required)

```bash
pnpm check:selfhost
```

Validates `Dockerfile` stages and `COPY --from` references, `docker-compose.yml` services/volumes/profiles/variables, `.env.example` coverage, and `docker/nginx/default.conf.template`. Actual image builds still require a Docker daemon.

## 4. Environment Variable Reference

| Variable | Default | Description |
| :--- | :--- | :--- |
| `VERQUA_PORT` / `PORT` | `8790` | API listen port |
| `VERQUA_HOST` | `127.0.0.1` | API listen address |
| `VERQUA_SQLITE_PATH` | `.local/verqua-dev.sqlite` in `dev:fullstack`; `:memory:` in standalone API | SQLite database file path (explicit value overrides `dev:fullstack` default) |
| `VERQUA_RESET_DB` | — | Set to `1` to clear local SQLite files (`-wal`/`-shm`/`-journal`) before `dev:fullstack` migrates and seeds |
| `VERQUA_PG_URL` / `VERQUA_DATABASE_URL` / `DATABASE_URL` | — | PostgreSQL URL (`postgres://...`) or SQLite path; `VERQUA_PG_URL` takes precedence |
| `VERQUA_SESSION_SECRET` | dev fallback | Session signing secret — **replace with strong random value in production** |
| `VERQUA_ENCRYPTION_KEY` | dev fallback | Connector/telemetry secret encryption key — **replace with 32-byte hex in production** |
| `VERQUA_AUTO_SEED` | enabled | Set to `false` to skip automatic `demo` tenant seeding at startup |
| `DEMO_SEARCH_URL` | `http://127.0.0.1:7801` | Upstream demo search URL used by seeded connectors |
| `VERQUA_API_URL` | `http://127.0.0.1:8790` | Vite dev proxy target (CLI/MCP also read `VERQUA_BASE_URL`) |
| `DEMO_SEARCH_PORT` | `7801` | `demo-search` listen port |
| `WEB_PORT` | `5173` | Vite dev server port for `pnpm dev:fullstack` |
| `VERQUA_API_PORT` | `8790` | Host port mapped to API in Compose |
| `VERQUA_WEB_PORT` | `8080` | Host port mapped to Web console in Compose |
| `API_UPSTREAM` | `http://api:8790` | Nginx reverse-proxy target inside the Web container |
| `GATEWAY_CONFIG` / `GATEWAY_CONFIG_FILE` | — | YAML config file path for the Node gateway entrypoint |
| `GATEWAY_PORT` / `PORT`, `GATEWAY_HOST` | `8787`, `0.0.0.0` | Gateway listen port and host |
| `GATEWAY_INTERNAL_TOKEN` | — | Bearer token protecting internal gateway endpoints (required) |
| `SEARCH_ADAPTER` / `SEARCH_BASE_URL` / `SEARCH_INDEX` | `demo` | Upstream search adapter override |
| `RULEPILOT_BASE_URL` / `RULEPILOT_DELIVERY_TOKEN` | — | Rule delivery & global blocklist API URL/token |
| `TRAFFICLAB_BASE_URL` / `TRAFFICLAB_TOKEN` | — | Experiment assignment & event API URL/token |
| `CASELOOP_BASE_URL` / `CASELOOP_INGEST_TOKEN` | — | Zero-result badcase ingest API URL/token |
| `GATEWAY_CONFIG_JSON` / `GATEWAY_CONFIG_YAML` | — | Gateway configuration for Cloudflare Workers runtime |
| `VERQUA_PUBLIC_URL` | — | **Required** public Worker origin for `pnpm deploy:cloudflare` |
| `VERQUA_WRANGLER_CONFIG` | `apps/api/wrangler.jsonc` | Optional path override for Wrangler config |
| `VERQUA_RUN_MIGRATIONS` | `true` | Set to `false` on Workers when schema/seed are applied out of band via D1 |
| `VERQUA_DEMO_MODE` | `false` | Enables low-CPU PBKDF2 iteration budget (1,000) for Workers Free demo instances only |
| `VERQUA_ASSISTANT_STREAMING` | `false` on Workers | Set to `true` to re-enable token streaming for the AI Assistant on Workers; the Worker defaults to buffered UI-message responses to stay within Cloudflare CPU limits |

## 5. Cloudflare Workers + D1 Demo Deployment

Verqua can run its entire demo stack (SPA assets, `/api/*`, `/v1/*`, `/ranking/*`, and D1 SQLite) inside a single Cloudflare Worker (`apps/api/src/cloudflare.ts`).

1. Copy the example Wrangler config (the local `apps/api/wrangler.jsonc` is gitignored):

   ```bash
   cp apps/api/wrangler.example.jsonc apps/api/wrangler.jsonc
   ```

2. Create a D1 database in your Cloudflare account and replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` in `apps/api/wrangler.jsonc` with your database ID.

3. Provide required Worker secrets and deploy with your public Worker URL:

   ```bash
   export VERQUA_SESSION_SECRET=$(openssl rand -hex 32)
   export VERQUA_ENCRYPTION_KEY=$(openssl rand -hex 32)
   VERQUA_PUBLIC_URL=https://verqua.<your-subdomain>.workers.dev pnpm deploy:cloudflare
   ```

What `scripts/deploy-cloudflare.mjs` does (low-write **incremental migration** mode by default — safe for Cloudflare D1 Free daily write limits):
1. Builds `@verqua/api` and the `@verqua/web` SPA bundle.
2. Checks/uploads `VERQUA_SESSION_SECRET` and `VERQUA_ENCRYPTION_KEY`.
3. Queries remote D1 `_verqua_migrations` (read-only), adopts pre-ledger `0001_init` baselines if present, and applies **only pending `000N_*.sql` statements** (`0` writes when already up to date).
4. Runs `wrangler deploy` and executes smoke tests against `/healthz`, `/`, `/login`, `/ranking/*`, demo login, `/api/platform/auth/me`, and `/api/overview`.

Useful flags:
- `--migrate-only`: Build `@verqua/api` and apply pending D1 migrations without deploying the Worker.
- `--skip-migrate`: Deploy Worker code without touching D1.
- `--reseed`: Opt-in full wipe and re-import of the 11,871-row demo seed via `apps/api/scripts/export-cloudflare-seed.mjs` (use only for initial database creation or deliberate demo resets; consumes significant D1 write quota).

> **Workers Free CPU budget note**: `apps/api/wrangler.example.jsonc` sets `VERQUA_RUN_MIGRATIONS=false` (avoiding cold-start D1 query spikes) and `VERQUA_DEMO_MODE=true` (so PBKDF2 uses 1,000 iterations instead of 120,000 to stay inside Workers Free's 10ms CPU limit). Keep `VERQUA_DEMO_MODE` unset/false on self-hosted Node/Docker instances to preserve 120,000 iterations.

## 6. Verification Commands

```bash
pnpm install --frozen-lockfile
pnpm typecheck                    # Type-check all packages (vue-tsc for web)
pnpm test                         # Full workspace unit/integration test suite
pnpm build                        # Compile TypeScript project references
pnpm build:pg                     # Verify dual-dialect SQLite + PostgreSQL schema parity
pnpm --filter @verqua/web build   # Build Vue 3 SPA production bundle
pnpm check:selfhost               # Static validation for Docker/Compose/Nginx/.env.example
pnpm test:e2e                     # demo-search + gateway smoke test
pnpm test:e2e:fullstack           # demo-search + API + gateway full HTTP loop
```
