import type {
  AuthActor,
  ChangeRequestDto,
  ChangeRequestProposerType,
  ChangeRequestService,
  EncryptionKeyInput,
  PlatformDatabase,
} from "@verqua/platform";
import type {
  ItemMetricsInput,
  ItemMetricsResult,
  MetricGranularity,
  ProjectMetricsSummaryResult,
  ProjectMetricsWindowInput,
  QueryMetricsInput,
  QueryMetricsResult,
} from "@verqua/shared";
import { TEL_CHANGE_KINDS } from "./db/schema.shared.js";
import { TelemetryError } from "./errors.js";
import { ingestTelemetryEvents, pruneTelemetryEvents, type IngestEnvelopeResult } from "./ingest.js";
import {
  authenticateIngestKey,
  createIngestKey,
  listIngestKeys,
  revokeIngestKey,
} from "./keys.js";
import { queryQueryMetrics } from "./metrics.js";
import { queryItemMetrics } from "./item-metrics.js";
import {
  getAiAnswerResolutionMetrics,
  type AiAnswerResolutionInput,
  type AiAnswerResolutionMetrics,
} from "./ai-answer-metrics.js";
import { getProjectMetricsSummary } from "./overview.js";
import {
  isRecord,
  safeJson,
  type CreatedIngestKeyResult,
  type IngestKeyDto,
  type TelemetryRuntime,
  type TelemetrySourceDto,
  type TelemetrySyncRunDto,
  type TelMetricsSourceRow,
} from "./model.js";
import {
  createDefaultTelemetryRegistry,
  type TelemetryProviderRegistry,
} from "./providers.js";
import {
  applySourceActivation,
  applySourceDisable,
  applySourceUpdate,
  createTelemetrySource,
  deleteDraftTelemetrySource,
  encryptSourceSecrets,
  getTelemetrySource,
  listTelemetrySources,
  listTelemetrySyncRuns,
  syncTelemetrySource,
  updateDraftTelemetrySource,
  type SourceUpdateChanges,
} from "./sources.js";

export interface TelemetryServiceOptions {
  db: PlatformDatabase;
  encryptionKey?: EncryptionKeyInput;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  retentionDays?: number;
  registry?: TelemetryProviderRegistry;
}

export class TelemetryService {
  readonly runtime: TelemetryRuntime;
  readonly registry: TelemetryProviderRegistry;

  constructor(options: TelemetryServiceOptions) {
    this.runtime = {
      db: options.db,
      ...(options.encryptionKey !== undefined
        ? { encryptionKey: options.encryptionKey }
        : {}),
      ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...(options.retentionDays !== undefined
        ? { retentionDays: options.retentionDays }
        : {}),
    };
    this.registry =
      options.registry ?? createDefaultTelemetryRegistry(this.runtime);
  }

  createMetricsReader() {
    return this.registry.metricsProvider("embedded").reader;
  }

  ingestEvents(
    tenantId: string,
    projectId: string,
    body: unknown,
  ): Promise<IngestEnvelopeResult> {
    return ingestTelemetryEvents(this.runtime, { tenantId, projectId, body });
  }

  pruneEvents(
    tenantId: string,
    options: { before?: string; retentionDays?: number } = {},
  ): Promise<{ deleted: number; cutoff: string }> {
    return pruneTelemetryEvents(this.runtime, { tenantId, ...options });
  }

  createIngestKey(
    tenantId: string,
    projectId: string,
    name: string,
    actor: AuthActor,
  ): Promise<CreatedIngestKeyResult> {
    return createIngestKey(this.runtime, { tenantId, projectId, name, actor });
  }

  listIngestKeys(tenantId: string, projectId?: string): Promise<IngestKeyDto[]> {
    return listIngestKeys(this.runtime, tenantId, projectId);
  }

  revokeIngestKey(
    tenantId: string,
    id: string,
    actor: AuthActor,
  ): Promise<IngestKeyDto> {
    return revokeIngestKey(this.runtime, { tenantId, id, actor });
  }

  authenticateIngestKey(rawKey: string | null | undefined) {
    return authenticateIngestKey(this.runtime, rawKey);
  }

  getQueryMetrics(input: QueryMetricsInput): Promise<QueryMetricsResult> {
    return queryQueryMetrics(this.runtime, input);
  }

  getItemMetrics(input: ItemMetricsInput): Promise<ItemMetricsResult> {
    return queryItemMetrics(this.runtime, input);
  }

  getAiAnswerResolutionMetrics(
    input: AiAnswerResolutionInput,
  ): Promise<AiAnswerResolutionMetrics> {
    return getAiAnswerResolutionMetrics(this.runtime, input);
  }

  getProjectMetricsSummary(
    input: ProjectMetricsWindowInput,
  ): Promise<ProjectMetricsSummaryResult> {
    return getProjectMetricsSummary(this.runtime, input);
  }

  listSources(tenantId: string, projectId?: string): Promise<TelemetrySourceDto[]> {
    return listTelemetrySources(this.runtime, tenantId, projectId);
  }

  getSource(tenantId: string, sourceId: string): Promise<TelemetrySourceDto> {
    return getTelemetrySource(this.runtime, tenantId, sourceId);
  }

  createSource(input: {
    tenantId: string;
    projectId: string;
    name: string;
    kind: string;
    config: unknown;
    secrets?: unknown;
    actor: AuthActor;
  }): Promise<TelemetrySourceDto> {
    return createTelemetrySource(this.runtime, this.registry, input);
  }

  updateDraftSource(input: {
    tenantId: string;
    sourceId: string;
    name?: unknown;
    config?: unknown;
    secrets?: unknown;
    actor: AuthActor;
  }): Promise<TelemetrySourceDto> {
    return updateDraftTelemetrySource(this.runtime, this.registry, input);
  }

  deleteDraftSource(input: {
    tenantId: string;
    sourceId: string;
    actor: AuthActor;
  }): Promise<{ id: string; deleted: boolean }> {
    return deleteDraftTelemetrySource(this.runtime, input);
  }

  syncSource(input: {
    tenantId: string;
    sourceId: string;
    from: string;
    to: string;
    granularity: MetricGranularity;
    changeRequestId?: string | null;
  }): Promise<{ run: TelemetrySyncRunDto; rows_upserted: number }> {
    return syncTelemetrySource(this.runtime, this.registry, input);
  }

  listSyncRuns(tenantId: string, sourceId?: string): Promise<TelemetrySyncRunDto[]> {
    return listTelemetrySyncRuns(this.runtime, tenantId, sourceId);
  }

  private async sourceRow(tenantId: string, sourceId: string): Promise<TelMetricsSourceRow> {
    const row = await this.runtime.db.get<TelMetricsSourceRow>(
      "SELECT * FROM tel_metrics_sources WHERE id = ? AND tenant_id = ?",
      [sourceId, tenantId],
    );
    if (!row) {
      throw new TelemetryError(404, "source_not_found", "Telemetry source not found");
    }
    return row;
  }

  private proposerFor(actor: AuthActor): {
    type: ChangeRequestProposerType;
    id: string;
  } {
    if (actor.type === "user") {
      if (actor.role !== "owner" && actor.role !== "admin") {
        throw new TelemetryError(
          403,
          "forbidden",
          "An authenticated owner/admin human session is required",
        );
      }
      return { type: "user", id: actor.userId ?? actor.id };
    }
    const scopes = actor.scopes ?? [];
    if (!scopes.includes("change_requests:propose") && !scopes.includes("*")) {
      throw new TelemetryError(
        403,
        "insufficient_scope",
        "change_requests:propose scope is required",
      );
    }
    return { type: "automation", id: actor.id };
  }

  private assertSourceProject(
    projectId: string | null,
    source: TelMetricsSourceRow,
  ): void {
    if (!projectId) {
      throw new TelemetryError(
        422,
        "invalid_change_payload",
        "project_id is required for telemetry source changes",
      );
    }
    if (source.project_id !== projectId) {
      throw new TelemetryError(
        422,
        "cross_project_operation_forbidden",
        "Telemetry source belongs to another project",
      );
    }
  }

  async proposeSourceActivation(
    changeRequests: ChangeRequestService,
    input: { tenantId: string; sourceId: string; actor: AuthActor },
  ): Promise<ChangeRequestDto> {
    const source = await this.sourceRow(input.tenantId, input.sourceId);
    if (source.status === "active") {
      throw new TelemetryError(409, "source_already_active", "Telemetry source is already active");
    }
    const proposer = this.proposerFor(input.actor);
    return changeRequests.create({
      tenantId: input.tenantId,
      projectId: source.project_id,
      kind: TEL_CHANGE_KINDS.activate,
      title: `Activate telemetry source ${source.name}`,
      summary: "Activating an external telemetry pull source in production",
      diff: {
        source_id: source.id,
        status: { before: source.status, after: "active" },
      },
      payload: { source_id: source.id },
      proposer,
    });
  }

  async proposeSourceUpdate(
    changeRequests: ChangeRequestService,
    input: {
      tenantId: string;
      sourceId: string;
      name?: unknown;
      config?: unknown;
      secrets?: unknown;
      actor: AuthActor;
    },
  ): Promise<ChangeRequestDto> {
    const source = await this.sourceRow(input.tenantId, input.sourceId);
    const provider = this.registry.getPullProvider(source.kind);
    const changes: SourceUpdateChanges = {};
    const diff: Record<string, unknown> = { source_id: source.id };
    if (input.name !== undefined) {
      if (typeof input.name !== "string" || !input.name.trim()) {
        throw new TelemetryError(422, "invalid_params", "name must be a non-empty string");
      }
      const name = input.name.trim();
      if (name.length > 120) {
        throw new TelemetryError(422, "invalid_params", "name exceeds 120 characters");
      }
      changes.name = name;
      diff.name = { before: source.name, after: name };
    }
    if (input.config !== undefined) {
      if (!isRecord(input.config)) {
        throw new TelemetryError(422, "invalid_params", "config must be an object");
      }
      provider.validateConfig(input.config);
      changes.config = input.config;
      diff.config = {
        before: safeJson<Record<string, unknown>>(source.config_json, {}),
        after: input.config,
      };
    }
    if (input.secrets !== undefined) {
      const encrypted =
        input.secrets === null
          ? null
          : await encryptSourceSecrets(this.runtime, input.secrets);
      changes.secrets_encrypted = encrypted;
      diff.secrets = input.secrets === null ? "removed" : "rotated";
    }
    if (
      changes.name === undefined &&
      changes.config === undefined &&
      changes.secrets_encrypted === undefined
    ) {
      throw new TelemetryError(422, "invalid_params", "No updatable fields supplied");
    }
    const proposer = this.proposerFor(input.actor);
    return changeRequests.create({
      tenantId: input.tenantId,
      projectId: source.project_id,
      kind: TEL_CHANGE_KINDS.update,
      title: `Update telemetry source ${source.name}`,
      summary: "Changing the configuration of a telemetry pull source",
      diff,
      payload: { source_id: source.id, changes },
      proposer,
    });
  }

  async proposeSourceDisable(
    changeRequests: ChangeRequestService,
    input: { tenantId: string; sourceId: string; actor: AuthActor },
  ): Promise<ChangeRequestDto> {
    const source = await this.sourceRow(input.tenantId, input.sourceId);
    if (source.status !== "active") {
      throw new TelemetryError(409, "source_not_active", "Only active sources can be disabled");
    }
    const proposer = this.proposerFor(input.actor);
    return changeRequests.create({
      tenantId: input.tenantId,
      projectId: source.project_id,
      kind: TEL_CHANGE_KINDS.disable,
      title: `Disable telemetry source ${source.name}`,
      summary: "Disabling an active telemetry pull source",
      diff: {
        source_id: source.id,
        status: { before: source.status, after: "disabled" },
      },
      payload: { source_id: source.id },
      proposer,
    });
  }

  async proposeSourceSync(
    changeRequests: ChangeRequestService,
    input: {
      tenantId: string;
      sourceId: string;
      from: unknown;
      to: unknown;
      granularity?: unknown;
      actor: AuthActor;
    },
  ): Promise<ChangeRequestDto> {
    const source = await this.sourceRow(input.tenantId, input.sourceId);
    if (source.status !== "active") {
      throw new TelemetryError(409, "source_not_active", "Telemetry source must be active before syncing");
    }
    if (typeof input.from !== "string" || typeof input.to !== "string") {
      throw new TelemetryError(422, "invalid_params", "from and to are required");
    }
    const fromMs = Date.parse(input.from);
    const toMs = Date.parse(input.to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
      throw new TelemetryError(422, "invalid_params", "from and to must form a valid window");
    }
    const granularity =
      input.granularity === undefined ? "day" : input.granularity;
    if (granularity !== "hour" && granularity !== "day") {
      throw new TelemetryError(422, "invalid_params", "granularity must be hour or day");
    }
    const from = new Date(fromMs).toISOString();
    const to = new Date(toMs).toISOString();
    const proposer = this.proposerFor(input.actor);
    return changeRequests.create({
      tenantId: input.tenantId,
      projectId: source.project_id,
      kind: TEL_CHANGE_KINDS.sync,
      title: `Sync telemetry source ${source.name}`,
      summary: "Running an external telemetry pull for a production query window",
      diff: { source_id: source.id, window: { from, to, granularity } },
      payload: { source_id: source.id, from, to, granularity },
      proposer,
    });
  }

  registerChangeHandlers(changeRequests: ChangeRequestService): void {
    const validateSource = async (
      tenantId: string,
      projectId: string | null,
      payload: Record<string, unknown>,
    ): Promise<TelMetricsSourceRow> => {
      const sourceId = payload.source_id;
      if (typeof sourceId !== "string" || !sourceId.trim()) {
        throw new TelemetryError(422, "invalid_change_payload", "source_id is required");
      }
      const source = await this.sourceRow(tenantId, sourceId);
      this.assertSourceProject(projectId, source);
      return source;
    };

    changeRequests.registerHandler(TEL_CHANGE_KINDS.activate, {
      riskLevel: "medium",
      validate: async ({ tenantId, projectId, payload }) => {
        const source = await validateSource(tenantId, projectId, payload);
        if (source.status === "active") {
          throw new TelemetryError(409, "source_already_active");
        }
        this.registry.getPullProvider(source.kind);
      },
      apply: async ({ request, actor }) => {
        const sourceId = request.payload.source_id as string;
        const dto = await applySourceActivation(this.runtime, this.registry, {
          tenantId: request.tenant_id,
          sourceId,
          actorId: actor.userId ?? actor.id,
        });
        return { source_id: dto.id, status: dto.status };
      },
    });

    changeRequests.registerHandler(TEL_CHANGE_KINDS.update, {
      riskLevel: "medium",
      validate: async ({ tenantId, projectId, payload }) => {
        const source = await validateSource(tenantId, projectId, payload);
        if (!isRecord(payload.changes)) {
          throw new TelemetryError(422, "invalid_change_payload", "changes is required");
        }
        const provider = this.registry.getPullProvider(source.kind);
        if (payload.changes.config !== undefined) {
          if (!isRecord(payload.changes.config)) {
            throw new TelemetryError(422, "invalid_change_payload", "changes.config must be an object");
          }
          provider.validateConfig(payload.changes.config);
        }
        if (payload.changes.name !== undefined) {
          if (typeof payload.changes.name !== "string" || !payload.changes.name.trim()) {
            throw new TelemetryError(422, "invalid_change_payload", "changes.name must be non-empty");
          }
        }
        if (
          payload.changes.secrets_encrypted !== undefined &&
          payload.changes.secrets_encrypted !== null &&
          typeof payload.changes.secrets_encrypted !== "string"
        ) {
          throw new TelemetryError(422, "invalid_change_payload", "changes.secrets_encrypted must be a string");
        }
      },
      apply: async ({ request, actor }) => {
        const sourceId = request.payload.source_id as string;
        const changes = request.payload.changes as Record<string, unknown>;
        const dto = await applySourceUpdate(this.runtime, this.registry, {
          tenantId: request.tenant_id,
          sourceId,
          changes: {
            ...(typeof changes.name === "string" ? { name: changes.name } : {}),
            ...(isRecord(changes.config) ? { config: changes.config } : {}),
            ...(changes.secrets_encrypted !== undefined
              ? {
                  secrets_encrypted:
                    (changes.secrets_encrypted as string | null) ?? null,
                }
              : {}),
          },
          actorId: actor.userId ?? actor.id,
        });
        return { source_id: dto.id, status: dto.status };
      },
    });

    changeRequests.registerHandler(TEL_CHANGE_KINDS.disable, {
      riskLevel: "medium",
      validate: async ({ tenantId, projectId, payload }) => {
        const source = await validateSource(tenantId, projectId, payload);
        if (source.status !== "active") {
          throw new TelemetryError(409, "source_not_active");
        }
      },
      apply: async ({ request, actor }) => {
        const sourceId = request.payload.source_id as string;
        const dto = await applySourceDisable(this.runtime, {
          tenantId: request.tenant_id,
          sourceId,
          actorId: actor.userId ?? actor.id,
        });
        return { source_id: dto.id, status: dto.status };
      },
    });

    changeRequests.registerHandler(TEL_CHANGE_KINDS.sync, {
      riskLevel: "medium",
      validate: async ({ tenantId, projectId, payload }) => {
        const source = await validateSource(tenantId, projectId, payload);
        if (source.status !== "active") {
          throw new TelemetryError(409, "source_not_active");
        }
        if (
          typeof payload.from !== "string" ||
          typeof payload.to !== "string" ||
          (payload.granularity !== "hour" && payload.granularity !== "day")
        ) {
          throw new TelemetryError(422, "invalid_change_payload", "from, to and granularity are required");
        }
        const fromMs = Date.parse(payload.from);
        const toMs = Date.parse(payload.to);
        if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
          throw new TelemetryError(422, "invalid_change_payload", "invalid sync window");
        }
      },
      apply: async ({ request }) => {
        const result = await this.syncSource({
          tenantId: request.tenant_id,
          sourceId: request.payload.source_id as string,
          from: request.payload.from as string,
          to: request.payload.to as string,
          granularity: request.payload.granularity as MetricGranularity,
          changeRequestId: request.id,
        });
        return {
          run_id: result.run.id,
          status: result.run.status,
          rows_upserted: result.rows_upserted,
          source: result.run.source_id,
        };
      },
      // Keep runtimeNow imported for future audit consistency? Not needed, remove usage.
    });
  }
}

export function createTelemetryService(options: TelemetryServiceOptions): TelemetryService {
  return new TelemetryService(options);
}
