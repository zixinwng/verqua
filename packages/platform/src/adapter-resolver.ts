import {
  AdapterError,
  createDemoAdapter,
  createElasticsearchAdapter,
  createOpenSearchAdapter,
  createRestJsonAdapter,
  normalizeConnectorSchema,
  type RestJsonAdapterConfig,
  type SearchEngineAdapterConfig,
  type SearchEngineAuth,
} from "@verqua/adapters";
import type { ConnectorFieldMapping } from "@verqua/shared";
import type { FetchLike, SearchAdapter } from "@verqua/runtime";
import { decryptSecret, type EncryptionKeyInput } from "./crypto.js";
import type { PlatformDatabase } from "./db/database.js";
import { resolveTenantProject } from "./projects.js";
import { safeJsonParse, type ConnectorRow, type ConnectorType } from "./types.js";

export class ProjectAdapterError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ProjectAdapterError";
    this.status = status;
    this.code = code;
  }
}

export interface ResolvedProjectAdapter {
  adapter: SearchAdapter;
  connector: {
    id: string;
    name: string;
    type: ConnectorType;
  };
}

export interface ProjectAdapterResolveInput {
  tenantId: string;
  projectId: string;
  env?: "primary" | "staging";
  connectorId?: string;
}

export interface ProjectAdapterResolver {
  resolve(input: ProjectAdapterResolveInput): Promise<ResolvedProjectAdapter>;
}

export interface CreateProjectAdapterResolverOptions {
  db: PlatformDatabase;
  encryptionKey: EncryptionKeyInput;
  fetchImpl?: FetchLike;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function toStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

function buildSearchEngineAuth(
  config: Record<string, unknown>,
  secrets: Record<string, unknown>,
): SearchEngineAuth | undefined {
  const apiKey = firstNonEmptyString(secrets.api_key, secrets.token, config.api_key);
  if (apiKey) return { type: "api_key", apiKey };
  const username = firstNonEmptyString(secrets.username, config.username);
  const password = firstNonEmptyString(secrets.password, config.password);
  if (username && password) return { type: "basic", username, password };
  return undefined;
}

function buildAdapterFromConnector(
  row: ConnectorRow,
  secrets: Record<string, unknown>,
  fetchImpl?: FetchLike,
): SearchAdapter {
  const config = safeJsonParse<Record<string, unknown>>(row.config_json, {});
  const timeoutMs =
    typeof config.timeout_ms === "number" && Number.isFinite(config.timeout_ms)
      ? config.timeout_ms
      : typeof config.timeoutMs === "number" && Number.isFinite(config.timeoutMs)
        ? config.timeoutMs
        : undefined;

  try {
    if (row.type === "demo") {
      const baseUrl = firstNonEmptyString(
        config.base_url,
        config.baseUrl,
        config.url,
        config.endpoint,
      );
      return createDemoAdapter({
        ...(baseUrl ? { mode: "http", baseUrl } : { mode: "in-process" }),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
    }

    if (row.type === "elasticsearch" || row.type === "opensearch") {
      const baseUrl =
        firstNonEmptyString(config.base_url, config.baseUrl, config.url, config.endpoint) ?? "";
      const index = firstNonEmptyString(config.index) ?? "";
      const auth = buildSearchEngineAuth(config, secrets);
      const adapterConfig: SearchEngineAdapterConfig = {
        baseUrl,
        index,
        ...(auth ? { auth } : {}),
        ...(Array.isArray(config.schema)
          ? { schema: config.schema as ConnectorFieldMapping[] }
          : {}),
        ...(Array.isArray(config.search_fields)
          ? {
              search_fields: config.search_fields.filter(
                (item): item is string => typeof item === "string",
              ),
            }
          : {}),
        ...(typeof config.category_field === "string"
          ? { category_field: config.category_field }
          : {}),
        ...(isRecord(config.fields)
          ? { fields: config.fields as SearchEngineAdapterConfig["fields"] }
          : {}),
        ...(typeof config.max_must_not_ids === "number" && Number.isFinite(config.max_must_not_ids)
          ? { max_must_not_ids: config.max_must_not_ids }
          : {}),
        ...(typeof config.max_boost === "number" && Number.isFinite(config.max_boost)
          ? { max_boost: config.max_boost }
          : {}),
        ...(typeof config.tie_breaker_field === "string"
          ? { tie_breaker_field: config.tie_breaker_field }
          : {}),
        ...(typeof config.enable_pit === "boolean" ? { enable_pit: config.enable_pit } : {}),
        ...(typeof config.pit_keep_alive === "string"
          ? { pit_keep_alive: config.pit_keep_alive }
          : {}),
        ...(typeof config.min_recall_fallback === "number" &&
        Number.isFinite(config.min_recall_fallback)
          ? { min_recall_fallback: config.min_recall_fallback }
          : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      };
      return row.type === "elasticsearch"
        ? createElasticsearchAdapter(adapterConfig)
        : createOpenSearchAdapter(adapterConfig);
    }

    if (row.type === "rest_json") {
      const rawRequest = isRecord(config.request) ? config.request : {};
      const url =
        firstNonEmptyString(
          rawRequest.url,
          config.url,
          config.endpoint,
          config.base_url,
          config.baseUrl,
        ) ?? "";
      const headers: Record<string, string> = {
        ...(toStringRecord(config.headers) ?? {}),
        ...(toStringRecord(rawRequest.headers) ?? {}),
      };
      const token = firstNonEmptyString(secrets.token, secrets.api_key);
      if (token && !headers.authorization && !headers.Authorization) {
        headers.authorization = `Bearer ${token}`;
      }
      const rawResponse = isRecord(config.response) ? config.response : {};
      const adapterConfig: RestJsonAdapterConfig = {
        request: {
          url,
          ...(typeof rawRequest.method === "string" ? { method: rawRequest.method } : {}),
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          ...(toStringRecord(rawRequest.query) ? { query: toStringRecord(rawRequest.query) } : {}),
          ...(toStringRecord(rawRequest.body) ? { body: toStringRecord(rawRequest.body) } : {}),
        },
        response: {
          items_path: firstNonEmptyString(rawResponse.items_path, config.items_path) ?? "items",
          ...(typeof rawResponse.total_path === "string"
            ? { total_path: rawResponse.total_path }
            : {}),
          fields: isRecord(rawResponse.fields)
            ? (rawResponse.fields as RestJsonAdapterConfig["response"]["fields"])
            : { item_id: "item_id", title: "title", price: "price" },
        },
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      };
      return createRestJsonAdapter(adapterConfig);
    }
  } catch (error) {
    if (error instanceof AdapterError) {
      throw new ProjectAdapterError(400, "invalid_connector_config", error.message);
    }
    throw error;
  }

  throw new ProjectAdapterError(
    400,
    "invalid_connector_config",
    `unsupported connector type: ${String(row.type)}`,
  );
}

/**
 * Resolves a project's bound search connector (`primary`, `staging`, or explicit
 * `connectorId`) into a live `@verqua/adapters` `SearchAdapter`.
 */
export function createProjectAdapterResolver(
  options: CreateProjectAdapterResolverOptions,
): ProjectAdapterResolver {
  return {
    async resolve(input) {
      const project = await resolveTenantProject(options.db, input.tenantId, input.projectId);
      if (!project) {
        throw new ProjectAdapterError(404, "project_not_found", "project not found");
      }

      const env = input.env ?? "primary";
      const explicitConnectorId =
        typeof input.connectorId === "string" && input.connectorId.trim().length > 0
          ? input.connectorId.trim()
          : null;
      const targetConnectorId =
        explicitConnectorId ??
        (env === "staging" ? project.staging_connector_id : project.primary_connector_id);

      if (!targetConnectorId) {
        throw new ProjectAdapterError(
          422,
          "project_connector_not_configured",
          `project ${project.slug} has no ${env} connector configured`,
        );
      }

      const connector = await options.db.get<ConnectorRow>(
        `SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at
         FROM connectors
         WHERE id = ? AND tenant_id = ?`,
        [targetConnectorId, input.tenantId],
      );
      if (!connector) {
        throw new ProjectAdapterError(404, "connector_not_found", "connector not found");
      }

      let secrets: Record<string, unknown> = {};
      if (connector.encrypted_secrets) {
        try {
          const decrypted = await decryptSecret(options.encryptionKey, connector.encrypted_secrets);
          secrets = safeJsonParse<Record<string, unknown>>(decrypted, {});
        } catch {
          throw new ProjectAdapterError(
            500,
            "connector_secret_decrypt_failed",
            "failed to decrypt connector secrets",
          );
        }
      }

      const adapter = buildAdapterFromConnector(connector, secrets, options.fetchImpl);
      return {
        adapter,
        connector: {
          id: connector.id,
          name: connector.name,
          type: connector.type,
        },
      };
    },
  };
}

export interface ProjectConnectorSchemaResult {
  connector_id: string | null;
  connector_type: ConnectorType | null;
  schema: ConnectorFieldMapping[];
  filterable_fields: ConnectorFieldMapping[];
  feature_eligible_fields: ConnectorFieldMapping[];
}

export async function resolveProjectConnectorSchema(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<ProjectConnectorSchemaResult> {
  const project = await resolveTenantProject(db, tenantId, projectId);
  if (!project || !project.primary_connector_id) {
    const defaults = normalizeConnectorSchema({});
    return {
      connector_id: null,
      connector_type: null,
      schema: defaults,
      filterable_fields: defaults.filter((f) => f.filterable),
      feature_eligible_fields: defaults.filter((f) => f.feature_eligible),
    };
  }
  const connector = await db.get<ConnectorRow>(
    `SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at
     FROM connectors
     WHERE id = ? AND tenant_id = ?`,
    [project.primary_connector_id, tenantId],
  );
  if (!connector) {
    const defaults = normalizeConnectorSchema({});
    return {
      connector_id: null,
      connector_type: null,
      schema: defaults,
      filterable_fields: defaults.filter((f) => f.filterable),
      feature_eligible_fields: defaults.filter((f) => f.feature_eligible),
    };
  }
  const config = safeJsonParse<Record<string, unknown>>(connector.config_json, {});
  const schema = normalizeConnectorSchema({
    ...(Array.isArray(config.schema) ? { schema: config.schema as ConnectorFieldMapping[] } : {}),
    ...(isRecord(config.fields)
      ? { fields: config.fields as SearchEngineAdapterConfig["fields"] }
      : {}),
    ...(Array.isArray(config.search_fields)
      ? {
          search_fields: config.search_fields.filter(
            (item): item is string => typeof item === "string",
          ),
        }
      : {}),
    ...(typeof config.category_field === "string"
      ? { category_field: config.category_field }
      : {}),
  });
  return {
    connector_id: connector.id,
    connector_type: connector.type,
    schema,
    filterable_fields: schema.filter((f) => f.filterable),
    feature_eligible_fields: schema.filter((f) => f.feature_eligible),
  };
}
