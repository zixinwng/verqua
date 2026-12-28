import {
  base64ToBytes,
  bytesToBase64,
  decryptSecret,
  encryptSecret,
  randomId,
  safeJsonParse,
  type EncryptionKeyInput,
  type PlatformDatabase,
  type RankingEndpointRow,
  type RankingModelRow,
  type RankingModelVersionRow,
  type RankingTrainingJobRow,
} from "@verqua/platform";
import type { DeliveredRankingEndpoint, RankingProviderMode } from "@verqua/runtime";
import { sha256Hex } from "@verqua/shared";
import {
  buildRankingDataset,
  type RankingDatasetStats,
  type RankingObjectivePreset,
  type RankingObjectiveWeights,
} from "./datasets.js";

export const MAX_ARTIFACT_BYTES = 20 * 1024 * 1024;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

export class RankingError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RankingError";
    this.status = status;
    this.code = code;
  }
}

export function isRankingError(err: unknown): err is RankingError {
  return err instanceof RankingError;
}

export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
}

/**
 * SSRF guard for ranking endpoints: allows only http/https schemes, always
 * blocks cloud metadata link-local addresses, and optionally blocks private/loopback
 * networks when `VERQUA_RANKING_ALLOW_PRIVATE_URLS=false` unless explicitly listed
 * in `VERQUA_RANKING_ALLOWED_HOSTS`.
 */
export function assertSafeEndpointUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new RankingError(422, "invalid_endpoint_url", "Endpoint URL must be a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new RankingError(
      422,
      "invalid_endpoint_url",
      "Endpoint URL protocol must be http or https",
    );
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === "169.254.169.254" ||
    hostname === "metadata.google.internal" ||
    hostname.startsWith("169.254.")
  ) {
    throw new RankingError(
      422,
      "blocked_endpoint_host",
      "Cloud metadata and link-local hosts are not allowed",
    );
  }
  const allowPrivate = process.env.VERQUA_RANKING_ALLOW_PRIVATE_URLS !== "false";
  if (!allowPrivate) {
    const allowlist = (process.env.VERQUA_RANKING_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const isPrivate =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname.startsWith("10.") ||
      hostname.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./u.test(hostname);
    if (isPrivate && !allowlist.includes(hostname)) {
      throw new RankingError(
        422,
        "blocked_endpoint_host",
        `Private network host ${hostname} is blocked by policy`,
      );
    }
  }
  return parsed.toString().replace(/\/+$/u, "");
}

export interface RankingEndpointDto {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  slug: string;
  stage_kind: "rank" | "rerank";
  provider_mode: RankingProviderMode;
  endpoint_url: string;
  has_auth_secret: boolean;
  timeout_ms: number;
  failure_policy: "fail_open" | "required";
  feature_fields: string[];
  supports_personalization: boolean;
  profile_fields: string[];
  transform_config: Record<string, unknown>;
  bound_model_id: string | null;
  bound_version_id: string | null;
  status: "active" | "inactive";
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface RankingModelVersionDto {
  id: string;
  tenant_id: string;
  model_id: string;
  version: string;
  artifact_format: string;
  artifact_uri: string | null;
  artifact_sha256: string | null;
  has_artifact_blob: boolean;
  feature_schema: Array<Record<string, unknown> | string>;
  metrics: Record<string, unknown>;
  training_job_id: string | null;
  status: string;
  created_by: string | null;
  created_at: string;
}

export interface RankingModelDto {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  slug: string;
  description: string | null;
  source_type: "auto_ltr" | "byo_artifact" | "external_service";
  framework: string;
  objective_preset: string;
  active_version_id: string | null;
  latest_version?: RankingModelVersionDto | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface RankingTrainingJobDto {
  id: string;
  tenant_id: string;
  project_id: string;
  model_id: string;
  config: Record<string, unknown>;
  dataset_stats: RankingDatasetStats | Record<string, unknown>;
  status: string;
  progress_pct: number;
  logs_tail: string | null;
  result_version_id: string | null;
  error_message: string | null;
  created_by: string | null;
  created_at: string;
  finished_at: string | null;
}

export function serializeEndpoint(row: RankingEndpointRow): RankingEndpointDto {
  const mode =
    row.provider_mode === "verqua_ranker" ||
    row.provider_mode === "triton_v2" ||
    row.provider_mode === "cohere_compatible"
      ? row.provider_mode
      : "external_http";
  const features = safeJsonParse<unknown>(row.feature_fields_json, []);
  const transform = safeJsonParse<unknown>(row.transform_config_json, {});
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    slug: row.slug,
    stage_kind: row.stage_kind === "rerank" ? "rerank" : "rank",
    provider_mode: mode,
    endpoint_url: row.endpoint_url,
    has_auth_secret: Boolean(row.encrypted_auth_header),
    timeout_ms: Number(row.timeout_ms ?? 150),
    failure_policy: row.failure_policy === "required" ? "required" : "fail_open",
    feature_fields: Array.isArray(features)
      ? features.filter((f): f is string => typeof f === "string" && f.trim() !== "")
      : [],
    supports_personalization:
      row.supports_personalization === true || row.supports_personalization === 1,
    profile_fields: (() => {
      const rawPf = safeJsonParse<unknown>(row.profile_fields_json ?? "[]", []);
      return Array.isArray(rawPf)
        ? rawPf.filter((f): f is string => typeof f === "string" && f.trim() !== "")
        : [];
    })(),
    transform_config:
      transform && typeof transform === "object" && !Array.isArray(transform)
        ? (transform as Record<string, unknown>)
        : {},
    bound_model_id: row.bound_model_id ?? null,
    bound_version_id: row.bound_version_id ?? null,
    status: row.status === "inactive" ? "inactive" : "active",
    last_health_status: row.last_health_status ?? null,
    last_latency_ms: row.last_latency_ms ?? null,
    last_checked_at: row.last_checked_at ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function serializeVersion(row: RankingModelVersionRow): RankingModelVersionDto {
  const schema = safeJsonParse<unknown>(row.feature_schema_json, []);
  const metrics = safeJsonParse<unknown>(row.metrics_json, {});
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    model_id: row.model_id,
    version: row.version,
    artifact_format: row.artifact_format,
    artifact_uri: row.artifact_uri ?? null,
    artifact_sha256: row.artifact_sha256 ?? null,
    has_artifact_blob: Boolean(row.artifact_blob_base64),
    feature_schema: Array.isArray(schema) ? (schema as Array<Record<string, unknown> | string>) : [],
    metrics:
      metrics && typeof metrics === "object" && !Array.isArray(metrics)
        ? (metrics as Record<string, unknown>)
        : {},
    training_job_id: row.training_job_id ?? null,
    status: row.status,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
  };
}

export function serializeModel(
  row: RankingModelRow,
  latestVersion?: RankingModelVersionDto | null,
): RankingModelDto {
  const sourceType =
    row.source_type === "auto_ltr" ||
    row.source_type === "byo_artifact" ||
    row.source_type === "external_service"
      ? row.source_type
      : "external_service";
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    slug: row.slug,
    description: row.description ?? null,
    source_type: sourceType,
    framework: row.framework,
    objective_preset: row.objective_preset,
    active_version_id: row.active_version_id ?? null,
    ...(latestVersion !== undefined ? { latest_version: latestVersion } : {}),
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function serializeTrainingJob(row: RankingTrainingJobRow): RankingTrainingJobDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    model_id: row.model_id,
    config: safeJsonParse<Record<string, unknown>>(row.config_json, {}),
    dataset_stats: safeJsonParse<Record<string, unknown>>(row.dataset_stats_json, {}),
    status: row.status,
    progress_pct: Number(row.progress_pct ?? 0),
    logs_tail: row.logs_tail ?? null,
    result_version_id: row.result_version_id ?? null,
    error_message: row.error_message ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    finished_at: row.finished_at ?? null,
  };
}

export async function decryptEndpointRow(
  encryptionKey: EncryptionKeyInput,
  row: RankingEndpointRow,
  modelVersion?: string | null,
): Promise<DeliveredRankingEndpoint> {
  let authHeader: string | null = null;
  if (row.encrypted_auth_header) {
    try {
      authHeader = await decryptSecret(encryptionKey, row.encrypted_auth_header);
    } catch {
      authHeader = null;
    }
  }
  const dto = serializeEndpoint(row);
  return {
    slug: dto.slug,
    stage_kind: dto.stage_kind,
    provider_mode: dto.provider_mode,
    endpoint_url: dto.endpoint_url,
    auth_header: authHeader,
    timeout_ms: dto.timeout_ms,
    failure_policy: dto.failure_policy,
    feature_fields: dto.feature_fields,
    supports_personalization: dto.supports_personalization,
    profile_fields: dto.profile_fields,
    transform_config: dto.transform_config,
    model_version: modelVersion ?? null,
  };
}

export async function listDeliveredRankingEndpoints(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId?: string,
): Promise<DeliveredRankingEndpoint[]> {
  const rows = projectId
    ? await db.all<RankingEndpointRow>(
        `SELECT * FROM ranking_endpoints
         WHERE tenant_id = ? AND project_id = ? AND status = 'active'
         ORDER BY updated_at DESC, id ASC`,
        [tenantId, projectId],
      )
    : await db.all<RankingEndpointRow>(
        `SELECT * FROM ranking_endpoints
         WHERE tenant_id = ? AND status = 'active'
         ORDER BY updated_at DESC, id ASC`,
        [tenantId],
      );
  const out: DeliveredRankingEndpoint[] = [];
  for (const row of rows) {
    let modelVersion: string | null = null;
    if (row.bound_version_id) {
      const ver = await db.get<{ version: string }>(
        "SELECT version FROM ranking_model_versions WHERE id = ? AND tenant_id = ?",
        [row.bound_version_id, tenantId],
      );
      modelVersion = ver?.version ?? null;
    }
    out.push(await decryptEndpointRow(encryptionKey, row, modelVersion));
  }
  return out;
}

export async function computeRankingEndpointsEtag(
  endpoints: DeliveredRankingEndpoint[],
): Promise<string> {
  const digest = await sha256Hex(
    JSON.stringify(
      endpoints.map((e) => ({
        slug: e.slug,
        stage_kind: e.stage_kind,
        provider_mode: e.provider_mode,
        endpoint_url: e.endpoint_url,
        timeout_ms: e.timeout_ms,
        failure_policy: e.failure_policy,
        feature_fields: e.feature_fields,
        supports_personalization: e.supports_personalization ?? false,
        profile_fields: e.profile_fields ?? [],
        transform_config: e.transform_config ?? {},
        model_version: e.model_version,
      })),
    ),
  );
  return `"rke-${digest.slice(0, 16)}"`;
}

export interface DeploySnippets {
  docker_run: string;
  docker_compose: string;
  k8s_yaml: string;
  curl_test: string;
}

export function buildDeploySnippets(
  endpoint: RankingEndpointDto,
  options: { apiBaseUrl: string; modelVersion?: string | null },
): DeploySnippets {
  const apiUrl = options.apiBaseUrl.replace(/\/+$/u, "");
  const slug = endpoint.slug;
  const ver = options.modelVersion || "latest";
  const image = "ghcr.io/verqua/verqua-ranker:cpu";

  const docker_run = [
    `docker run -d --name verqua-ranker-${slug} \\`,
    `  -p 8081:8080 \\`,
    `  -e VERQUA_API_URL="${apiUrl}" \\`,
    `  -e VERQUA_TOKEN="<YOUR_VERQUA_API_TOKEN>" \\`,
    `  -e VERQUA_ENDPOINT_SLUG="${slug}" \\`,
    `  -e VERQUA_POLL_SECONDS="30" \\`,
    `  ${image}`,
  ].join("\n");

  const docker_compose = [
    `services:`,
    `  verqua-ranker-${slug}:`,
    `    image: ${image}`,
    `    restart: unless-stopped`,
    `    ports:`,
    `      - "8081:8080"`,
    `    environment:`,
    `      VERQUA_API_URL: "${apiUrl}"`,
    `      VERQUA_TOKEN: "\${VERQUA_TOKEN}"`,
    `      VERQUA_ENDPOINT_SLUG: "${slug}"`,
    `      VERQUA_POLL_SECONDS: "30"`,
    `    healthcheck:`,
    `      test: ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz')"]`,
    `      interval: 15s`,
    `      timeout: 3s`,
    `      retries: 3`,
  ].join("\n");

  const k8s_yaml = [
    `apiVersion: apps/v1`,
    `kind: Deployment`,
    `metadata:`,
    `  name: verqua-ranker-${slug}`,
    `  labels:`,
    `    app: verqua-ranker-${slug}`,
    `spec:`,
    `  replicas: 2`,
    `  selector:`,
    `    matchLabels:`,
    `      app: verqua-ranker-${slug}`,
    `  template:`,
    `    metadata:`,
    `      labels:`,
    `        app: verqua-ranker-${slug}`,
    `    spec:`,
    `      containers:`,
    `        - name: ranker`,
    `          image: ${image}`,
    `          ports:`,
    `            - containerPort: 8080`,
    `          env:`,
    `            - name: VERQUA_API_URL`,
    `              value: "${apiUrl}"`,
    `            - name: VERQUA_TOKEN`,
    `              valueFrom:`,
    `                secretKeyRef:`,
    `                  name: verqua-ranker-secret`,
    `                  key: token`,
    `            - name: VERQUA_ENDPOINT_SLUG`,
    `              value: "${slug}"`,
    `          readinessProbe:`,
    `            httpGet:`,
    `              path: /healthz`,
    `              port: 8080`,
    `            initialDelaySeconds: 5`,
    `            periodSeconds: 10`,
    `          resources:`,
    `            requests:`,
    `              cpu: "500m"`,
    `              memory: "512Mi"`,
    `            limits:`,
    `              cpu: "2"`,
    `              memory: "2Gi"`,
    `---`,
    `apiVersion: v1`,
    `kind: Service`,
    `metadata:`,
    `  name: verqua-ranker-${slug}`,
    `spec:`,
    `  selector:`,
    `    app: verqua-ranker-${slug}`,
    `  ports:`,
    `    - port: 80`,
    `      targetPort: 8080`,
    `---`,
    `apiVersion: autoscaling/v2`,
    `kind: HorizontalPodAutoscaler`,
    `metadata:`,
    `  name: verqua-ranker-${slug}-hpa`,
    `spec:`,
    `  scaleTargetRef:`,
    `    apiVersion: apps/v1`,
    `    kind: Deployment`,
    `    name: verqua-ranker-${slug}`,
    `  minReplicas: 2`,
    `  maxReplicas: 10`,
    `  metrics:`,
    `    - type: Resource`,
    `      resource:`,
    `        name: cpu`,
    `        target:`,
    `          type: Utilization`,
    `          averageUtilization: 70`,
  ].join("\n");

  const curl_test = [
    `curl -sS -X POST "${endpoint.endpoint_url}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${JSON.stringify({
      protocol_version: "1.0",
      trace_id: "trc_demo_001",
      project_id: endpoint.project_id,
      stage_kind: endpoint.stage_kind,
      model_version: ver,
      query: "wireless noise cancelling headphones",
      top_n: 2,
      params: {},
      candidates: [
        { item_id: "sku_1", title: "Sony WH-1000XM5", score: 12.4, base_score: 12.4, source_order: 0, attributes: { sales_30d: 1820, ctr_7d: 0.142 } },
        { item_id: "sku_2", title: "Basic Earbuds", score: 9.8, base_score: 9.8, source_order: 1, attributes: { sales_30d: 310, ctr_7d: 0.05 } },
      ],
    })}'`,
  ].join("\n");

  return { docker_run, docker_compose, k8s_yaml, curl_test };
}

export function validateSlug(raw: unknown, fallbackName?: string): string {
  const source =
    typeof raw === "string" && raw.trim()
      ? raw.trim()
      : fallbackName
        ? fallbackName
        : "";
  const slug = normalizeSlug(source);
  if (!slug || !SLUG_RE.test(slug)) {
    throw new RankingError(
      422,
      "invalid_slug",
      "Slug must match ^[a-z0-9][a-z0-9_-]{0,63}$",
    );
  }
  return slug;
}

export async function prepareArtifactBlob(input: {
  base64?: string | null;
  bytes?: Uint8Array | null;
}): Promise<{ blobBase64: string | null; sha256: string | null }> {
  let bytes: Uint8Array | null = null;
  if (input.bytes && input.bytes.byteLength > 0) {
    bytes = input.bytes;
  } else if (typeof input.base64 === "string" && input.base64.trim() !== "") {
    try {
      bytes = base64ToBytes(input.base64.trim());
    } catch {
      throw new RankingError(422, "invalid_artifact", "Artifact payload is not valid base64");
    }
  }
  if (!bytes) return { blobBase64: null, sha256: null };
  if (bytes.byteLength > MAX_ARTIFACT_BYTES) {
    throw new RankingError(413, "artifact_too_large", "Artifact exceeds 20 MB limit");
  }
  const digest = await sha256Hex(bytes);
  return {
    blobBase64: bytesToBase64(bytes),
    sha256: digest,
  };
}

export async function maybeEncryptAuthHeader(
  encryptionKey: EncryptionKeyInput,
  authHeader: unknown,
): Promise<string | null> {
  if (typeof authHeader !== "string" || authHeader.trim() === "") return null;
  return encryptSecret(encryptionKey, authHeader.trim());
}

export async function nextModelVersionLabel(
  db: PlatformDatabase,
  modelId: string,
): Promise<string> {
  const rows = await db.all<{ version: string }>(
    "SELECT version FROM ranking_model_versions WHERE model_id = ?",
    [modelId],
  );
  let maxSeq = 0;
  for (const row of rows) {
    const match = /^v(\d+)$/u.exec(row.version);
    if (match?.[1]) {
      const n = Number(match[1]);
      if (Number.isInteger(n) && n > maxSeq) maxSeq = n;
    }
  }
  return `v${maxSeq + 1}`;
}

export async function createTrainingJobWithHealthCheck(input: {
  db: PlatformDatabase;
  tenantId: string;
  projectId: string;
  modelId: string;
  config: {
    days?: number;
    objective_preset?: RankingObjectivePreset;
    custom_weights?: RankingObjectiveWeights;
    min_relevance_guardrail?: number;
    framework?: string;
    position_debiasing?: boolean;
    include_gold_labels?: boolean;
    cluster_id?: string | null;
    cv_folds?: number;
  };
  createdBy: string;
  now: Date;
  trainerUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<RankingTrainingJobDto> {
  const dataset = await buildRankingDataset(input.db, {
    tenantId: input.tenantId,
    projectId: input.projectId,
    days: input.config.days ?? 30,
    objectivePreset: input.config.objective_preset ?? "ctr",
    ...(input.config.custom_weights ? { customWeights: input.config.custom_weights } : {}),
    ...(input.config.min_relevance_guardrail !== undefined
      ? { minRelevanceGuardrail: input.config.min_relevance_guardrail }
      : {}),
    positionDebiasing: input.config.position_debiasing !== false,
    includeGoldLabels: input.config.include_gold_labels !== false,
    clusterId: input.config.cluster_id ?? null,
    now: input.now,
    limit: 5000,
  });

  const jobId = randomId("rtj");
  const at = input.now.toISOString();
  await input.db.run(
    `INSERT INTO ranking_training_jobs
       (id, tenant_id, project_id, model_id, config_json, dataset_stats_json, status,
        progress_pct, logs_tail, result_version_id, error_message, created_by, created_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', 0, ?, NULL, NULL, ?, ?, NULL)`,
    [
      jobId,
      input.tenantId,
      input.projectId,
      input.modelId,
      JSON.stringify({
        days: input.config.days ?? 30,
        objective_preset: input.config.objective_preset ?? "ctr",
        ...(input.config.custom_weights ? { custom_weights: input.config.custom_weights } : {}),
        min_relevance_guardrail: input.config.min_relevance_guardrail ?? 1,
        framework: input.config.framework ?? "lightgbm",
        position_debiasing: input.config.position_debiasing !== false,
        include_gold_labels: input.config.include_gold_labels !== false,
        cluster_id: input.config.cluster_id ?? null,
        cv_folds: input.config.cv_folds ?? 3,
      }),
      JSON.stringify(dataset.stats),
      `[queued] ${dataset.stats.total_rows} rows across ${dataset.stats.valid_queries} queries prepared.`,
      input.createdBy,
      at,
    ],
  );

  // Optional async HTTP dispatch to standalone verqua-trainer container
  const trainerUrl = input.trainerUrl ?? process.env.VERQUA_TRAINER_URL;
  if (trainerUrl && trainerUrl.trim() !== "") {
    const dispatch = (input.fetchImpl ?? fetch)(`${trainerUrl.replace(/\/+$/u, "")}/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        job_id: jobId,
        tenant_id: input.tenantId,
        project_id: input.projectId,
        model_id: input.modelId,
        config: input.config,
      }),
    }).catch(() => undefined);
    void dispatch;
  }

  const row = await input.db.get<RankingTrainingJobRow>(
    "SELECT * FROM ranking_training_jobs WHERE id = ? AND tenant_id = ?",
    [jobId, input.tenantId],
  );
  return serializeTrainingJob(row!);
}
