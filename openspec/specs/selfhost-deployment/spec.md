# selfhost-deployment Specification

## Purpose

Package Verqua for self-hosted operation with multi-target container images, a one-command Compose stack for the API, Web console, Gateway and optional demo search engine, persistent API storage and repeatable static checks for deployment assets.

## Requirements

### Requirement: Multi-Target Container Image
The root `Dockerfile` SHALL define named build targets `gateway`, `api`, `web` and `demo-search`. The default final target SHALL remain the gateway image running `node apps/gateway/dist/cli.js` as a non-root user on port 8787.

#### Scenario: Default build remains a gateway image
- **WHEN** the image is built without a target selector
- **THEN** the resulting image runs the gateway CLI, exposes port 8787 and stays compatible with existing gateway configuration environment variables

#### Scenario: Named targets exist
- **WHEN** the Dockerfile is parsed for stages
- **THEN** stages named `gateway`, `api`, `web` and `demo-search` exist, and `gateway` is the final default stage

### Requirement: API Container Persistence and Connectivity
The `api` target SHALL run `node apps/api/dist/node.js` as a non-root user on port 8790 with `VERQUA_HOST=0.0.0.0`, default `VERQUA_SQLITE_PATH=/app/data/verqua.sqlite`, a writable `/app/data` volume, and PostgreSQL support through `VERQUA_PG_URL`.

#### Scenario: API image persists SQLite data
- **WHEN** the `api` target runs with the default environment and a volume mounted at `/app/data`
- **THEN** the API binds `0.0.0.0:8790` and stores SQLite data at `/app/data/verqua.sqlite`

#### Scenario: PostgreSQL environment switches database
- **WHEN** `VERQUA_PG_URL` is set in the API container environment
- **THEN** the API selects PostgreSQL instead of the SQLite file path

### Requirement: Web Static Serving and Reverse Proxy
The `web` target SHALL serve the built Web console static assets through Nginx with SPA fallback and reverse proxy `/api` and `/v1` to an `${API_UPSTREAM}` backend.

#### Scenario: Web image reverse proxies API paths
- **WHEN** the `web` target runs with `API_UPSTREAM` pointing at the API service
- **THEN** Nginx serves the static SPA with history fallback and forwards `/api` and `/v1` requests to the configured upstream

### Requirement: Self-Hosted Compose Stack
The repository SHALL include a root `docker-compose.yml` defining `api` with a persistent named volume for `/app/data`, `web` depending on `api`, `gateway` wired to the API and demo-search service names, and `demo-search` under the optional `demo` profile, plus `.env.example` and a README self-hosting section.

#### Scenario: Core stack starts API, Web and Gateway
- **WHEN** an operator runs `docker compose up -d --build` without enabling optional profiles
- **THEN** the `api`, `web` and `gateway` services are defined and built from their respective Dockerfile targets, with the API data directory backed by a named volume and the Web console exposed on a host port

#### Scenario: Demo profile adds the demo search engine
- **WHEN** the operator enables the `demo` profile
- **THEN** the `demo-search` service runs on port 7801 and the gateway demo adapter points to `http://demo-search:7801`

#### Scenario: Environment template documents overrides
- **WHEN** the operator copies `.env.example` to `.env`
- **THEN** the file documents ports, session/encryption secrets, SQLite/PG database settings and gateway API token settings referenced by the Compose file

### Requirement: Static Deployment Asset Validation
The repository SHALL provide a dependency-free static validator (`pnpm check:selfhost`) that parses `docker-compose.yml` and checks Dockerfile targets, Compose services/targets/volumes/profiles/environment references and `.env.example` variables without requiring a Docker daemon.

#### Scenario: Valid assets pass static checks
- **WHEN** `pnpm check:selfhost` runs on the repository assets
- **THEN** it exits successfully after verifying Dockerfile targets, Compose service/target/volume/profile wiring and `.env.example` variables

#### Scenario: Invalid Compose target is reported
- **WHEN** a Compose service references a Dockerfile target that does not exist or omits the named API volume
- **THEN** the validator exits non-zero with a message identifying the invalid asset
