import {
  checkProjectAiCapability,
  decryptSecret,
  encryptSecret,
  randomId,
  safeJsonParse,
  type AiAnswerKnowledgeSourceRow,
  type AiAnswerProfileRow,
  type AiAnswerUsageDailyRow,
  type AiAnswerVersionRow,
  type EncryptionKeyInput,
  type PlatformDatabase,
} from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import {
  DEFAULT_AI_ANSWER_GUARDRAILS,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_TRIGGER_POLICY,
  DEFAULT_USER_TEMPLATE,
  createKnowledgeSourceProvider,
  streamExternalAiAnswer,
  type AiAnswerContextStrategy,
  type AiAnswerExternalProtocol,
  type AiAnswerGuardrailsConfig,
  type AiAnswerKnowledgeSourceKind,
  type AiAnswerModelConfig,
  type AiAnswerProfileMode,
  type AiAnswerProviderPreset,
  type DeliveredAiAnswerConfig,
  type KnowledgeSourceRuntimeConfig,
  type TriggerPolicyConfig,
} from "@verqua/runtime";

export class AiAnswerError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AiAnswerError";
    this.status = status;
    this.code = code;
  }
}

export function isAiAnswerError(err: unknown): err is AiAnswerError {
  return err instanceof AiAnswerError;
}

export const KNOWLEDGE_SOURCE_KINDS = new Set<AiAnswerKnowledgeSourceKind>([
  "serp_top_k",
  "external_http_retriever",
  "structured_tool_source",
]);

export const PROVIDER_PRESETS = new Set<AiAnswerProviderPreset>([
  "verqua_kb_v1",
  "opensearch_hybrid",
  "dify",
  "ragflow",
  "custom_json",
]);

export const PROFILE_MODES = new Set<AiAnswerProfileMode>([
  "builtin_rag",
  "external_service",
]);

export const EXTERNAL_PROTOCOLS = new Set<AiAnswerExternalProtocol>([
  "verqua_ai_answer_v1_sse",
  "verqua_ai_answer_v1_json",
]);

export interface KnowledgeSourceDto {
  id: string;
  tenant_id: string;
  project_id: string;
  slug: string;
  name: string;
  source_type: AiAnswerKnowledgeSourceKind;
  provider_preset: AiAnswerProviderPreset;
  endpoint_url: string | null;
  has_auth_header: boolean;
  config: Record<string, unknown>;
  enabled: boolean;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiAnswerProfileDto {
  id: string;
  tenant_id: string;
  project_id: string;
  slug: string;
  name: string;
  description: string | null;
  mode: AiAnswerProfileMode;
  external_endpoint_url: string | null;
  external_protocol: AiAnswerExternalProtocol;
  has_external_auth: boolean;
  active_version_id: string | null;
  active_version: string | null;
  trigger_policy: TriggerPolicyConfig;
  guardrails: AiAnswerGuardrailsConfig;
  enabled: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiAnswerVersionDto {
  id: string;
  tenant_id: string;
  project_id: string;
  profile_id: string;
  version: string;
  seq: number;
  status: string;
  system_prompt: string;
  user_template: string;
  context_strategy: AiAnswerContextStrategy;
  model_config: AiAnswerModelConfig;
  trigger_policy_snapshot: TriggerPolicyConfig;
  guardrails_snapshot: AiAnswerGuardrailsConfig;
  gate_run_id: string | null;
  gate_status: string | null;
  submitted_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  rejected_by: string | null;
  rejected_at: string | null;
  review_note: string | null;
  published_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export function serializeKnowledgeSource(row: AiAnswerKnowledgeSourceRow): KnowledgeSourceDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    slug: row.slug,
    name: row.name,
    source_type: row.source_type as AiAnswerKnowledgeSourceKind,
    provider_preset: row.provider_preset as AiAnswerProviderPreset,
    endpoint_url: row.endpoint_url ?? null,
    has_auth_header: Boolean(row.encrypted_auth_header),
    config: safeJsonParse<Record<string, unknown>>(row.config_json, {}),
    enabled: Boolean(row.enabled),
    last_health_status: row.last_health_status ?? null,
    last_latency_ms: row.last_latency_ms ?? null,
    last_checked_at: row.last_checked_at ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function serializeProfile(row: AiAnswerProfileRow): AiAnswerProfileDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    slug: row.slug,
    name: row.name,
    description: row.description ?? null,
    mode: row.mode as AiAnswerProfileMode,
    external_endpoint_url: row.external_endpoint_url ?? null,
    external_protocol: row.external_protocol as AiAnswerExternalProtocol,
    has_external_auth: Boolean(row.encrypted_external_auth),
    active_version_id: row.active_version_id ?? null,
    active_version: row.active_version ?? null,
    trigger_policy: {
      ...DEFAULT_TRIGGER_POLICY,
      ...safeJsonParse<TriggerPolicyConfig>(row.trigger_policy_json, {}),
    },
    guardrails: {
      ...DEFAULT_AI_ANSWER_GUARDRAILS,
      ...safeJsonParse<AiAnswerGuardrailsConfig>(row.guardrails_json, {}),
    },
    enabled: Boolean(row.enabled),
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function serializeVersion(row: AiAnswerVersionRow): AiAnswerVersionDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    profile_id: row.profile_id,
    version: row.version,
    seq: row.seq,
    status: row.status,
    system_prompt: row.system_prompt,
    user_template: row.user_template,
    context_strategy: safeJsonParse<AiAnswerContextStrategy>(row.context_strategy_json, {}),
    model_config: safeJsonParse<AiAnswerModelConfig>(row.model_config_json, {}),
    trigger_policy_snapshot: safeJsonParse<TriggerPolicyConfig>(
      row.trigger_policy_snapshot_json,
      {},
    ),
    guardrails_snapshot: safeJsonParse<AiAnswerGuardrailsConfig>(
      row.guardrails_snapshot_json,
      {},
    ),
    gate_run_id: row.gate_run_id ?? null,
    gate_status: row.gate_status ?? null,
    submitted_by: row.submitted_by ?? null,
    submitted_at: row.submitted_at ?? null,
    approved_by: row.approved_by ?? null,
    approved_at: row.approved_at ?? null,
    rejected_by: row.rejected_by ?? null,
    rejected_at: row.rejected_at ?? null,
    review_note: row.review_note ?? null,
    published_at: row.published_at ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function slugify(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
}

async function maybeDecrypt(
  encryptionKey: EncryptionKeyInput,
  encrypted: string | null | undefined,
): Promise<string | null> {
  if (!encrypted) return null;
  try {
    return await decryptSecret(encryptionKey, encrypted);
  } catch {
    return null;
  }
}

export async function listKnowledgeSources(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<KnowledgeSourceDto[]> {
  const rows = await db.all<AiAnswerKnowledgeSourceRow>(
    `SELECT * FROM ai_answer_knowledge_sources
     WHERE tenant_id = ? AND project_id = ?
     ORDER BY created_at ASC, id ASC`,
    [tenantId, projectId],
  );
  return rows.map(serializeKnowledgeSource);
}

export async function createKnowledgeSource(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  actorId: string,
  body: Record<string, unknown>,
  now = new Date(),
): Promise<KnowledgeSourceDto> {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new AiAnswerError(422, "invalid_name", "name is required");
  const slug = slugify(typeof body.slug === "string" && body.slug.trim() ? body.slug : name);
  if (!slug) throw new AiAnswerError(422, "invalid_slug", "valid slug is required");
  const sourceType = String(body.source_type ?? "external_http_retriever") as AiAnswerKnowledgeSourceKind;
  if (!KNOWLEDGE_SOURCE_KINDS.has(sourceType)) {
    throw new AiAnswerError(422, "invalid_source_type", `unsupported source_type: ${sourceType}`);
  }
  const preset = String(body.provider_preset ?? "verqua_kb_v1") as AiAnswerProviderPreset;
  if (!PROVIDER_PRESETS.has(preset)) {
    throw new AiAnswerError(422, "invalid_preset", `unsupported provider_preset: ${preset}`);
  }
  const existing = await db.get<AiAnswerKnowledgeSourceRow>(
    `SELECT * FROM ai_answer_knowledge_sources WHERE project_id = ? AND slug = ?`,
    [projectId, slug],
  );
  if (existing) {
    throw new AiAnswerError(409, "duplicate_slug", `knowledge source "${slug}" already exists`);
  }
  const id = randomId("aks");
  const nowIso = now.toISOString();
  const endpointUrl =
    typeof body.endpoint_url === "string" && body.endpoint_url.trim()
      ? body.endpoint_url.trim()
      : null;
  const authHeader =
    typeof body.auth_header === "string" && body.auth_header.trim()
      ? await encryptSecret(encryptionKey, body.auth_header.trim())
      : null;
  const config =
    body.config && typeof body.config === "object" && !Array.isArray(body.config)
      ? body.config
      : {};
  const enabled = body.enabled !== undefined ? Boolean(body.enabled) : true;
  await db.run(
    `INSERT INTO ai_answer_knowledge_sources
      (id, tenant_id, project_id, slug, name, source_type, provider_preset, endpoint_url,
       encrypted_auth_header, config_json, enabled, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      projectId,
      slug,
      name,
      sourceType,
      preset,
      endpointUrl,
      authHeader,
      JSON.stringify(config),
      enabled ? 1 : 0,
      actorId,
      nowIso,
      nowIso,
    ],
  );
  const created = await db.get<AiAnswerKnowledgeSourceRow>(
    `SELECT * FROM ai_answer_knowledge_sources WHERE id = ? AND tenant_id = ?`,
    [id, tenantId],
  );
  return serializeKnowledgeSource(created!);
}

export async function updateKnowledgeSource(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  sourceId: string,
  body: Record<string, unknown>,
  now = new Date(),
): Promise<KnowledgeSourceDto> {
  const row = await db.get<AiAnswerKnowledgeSourceRow>(
    `SELECT * FROM ai_answer_knowledge_sources WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [sourceId, tenantId, projectId],
  );
  if (!row) throw new AiAnswerError(404, "source_not_found", "knowledge source not found");
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : row.name;
  const preset =
    typeof body.provider_preset === "string" &&
    PROVIDER_PRESETS.has(body.provider_preset as AiAnswerProviderPreset)
      ? body.provider_preset
      : row.provider_preset;
  const endpointUrl =
    body.endpoint_url !== undefined
      ? typeof body.endpoint_url === "string" && body.endpoint_url.trim()
        ? body.endpoint_url.trim()
        : null
      : row.endpoint_url;
  const encryptedAuth =
    body.auth_header !== undefined
      ? typeof body.auth_header === "string" && body.auth_header.trim()
        ? await encryptSecret(encryptionKey, body.auth_header.trim())
        : null
      : row.encrypted_auth_header;
  const configJson =
    body.config && typeof body.config === "object" && !Array.isArray(body.config)
      ? JSON.stringify(body.config)
      : row.config_json;
  const enabled = body.enabled !== undefined ? Boolean(body.enabled) : Boolean(row.enabled);
  const nowIso = now.toISOString();
  await db.run(
    `UPDATE ai_answer_knowledge_sources
     SET name = ?, provider_preset = ?, endpoint_url = ?, encrypted_auth_header = ?,
         config_json = ?, enabled = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [name, preset, endpointUrl, encryptedAuth, configJson, enabled ? 1 : 0, nowIso, sourceId, tenantId, projectId],
  );
  const updated = await db.get<AiAnswerKnowledgeSourceRow>(
    `SELECT * FROM ai_answer_knowledge_sources WHERE id = ?`,
    [sourceId],
  );
  return serializeKnowledgeSource(updated!);
}

export async function deleteKnowledgeSource(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  sourceId: string,
): Promise<{ deleted: boolean; id: string }> {
  const row = await db.get<AiAnswerKnowledgeSourceRow>(
    `SELECT * FROM ai_answer_knowledge_sources WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [sourceId, tenantId, projectId],
  );
  if (!row) throw new AiAnswerError(404, "source_not_found", "knowledge source not found");
  await db.run(
    `DELETE FROM ai_answer_knowledge_sources WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [sourceId, tenantId, projectId],
  );
  return { deleted: true, id: sourceId };
}

export async function testKnowledgeSource(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  sourceId: string,
  query: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  now = new Date(),
): Promise<{
  healthy: boolean;
  latency_ms: number;
  sample_chunks: Array<{ source_id: string; title: string; snippet: string; score: number }>;
}> {
  const row = await db.get<AiAnswerKnowledgeSourceRow>(
    `SELECT * FROM ai_answer_knowledge_sources WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [sourceId, tenantId, projectId],
  );
  if (!row) throw new AiAnswerError(404, "source_not_found", "knowledge source not found");
  const authHeader = await maybeDecrypt(encryptionKey, row.encrypted_auth_header);
  const runtimeCfg: KnowledgeSourceRuntimeConfig = {
    id: row.id,
    slug: row.slug,
    name: row.name,
    source_type: row.source_type as AiAnswerKnowledgeSourceKind,
    provider_preset: row.provider_preset as AiAnswerProviderPreset,
    endpoint_url: row.endpoint_url,
    auth_header: authHeader,
    enabled: true,
    config: safeJsonParse<Record<string, unknown>>(row.config_json, {}),
  };
  const provider = createKnowledgeSourceProvider(runtimeCfg);
  const started = Date.now();
  const chunks = await provider.retrieve({
    query: query || "降噪耳机怎么选",
    serpItems: [],
    topK: 3,
    maxSnippetChars: 240,
    fetchImpl,
  });
  const latencyMs = Math.max(0, Date.now() - started);
  const healthy =
    row.source_type === "serp_top_k" ? true : !row.endpoint_url || chunks.length > 0;
  await db.run(
    `UPDATE ai_answer_knowledge_sources
     SET last_health_status = ?, last_latency_ms = ?, last_checked_at = ?, updated_at = ?
     WHERE id = ?`,
    [healthy ? "healthy" : "degraded", latencyMs, now.toISOString(), now.toISOString(), sourceId],
  );
  return {
    healthy,
    latency_ms: latencyMs,
    sample_chunks: chunks.map((c) => ({
      source_id: c.source_id,
      title: c.title,
      snippet: c.snippet,
      score: c.score,
    })),
  };
}

export async function listProfiles(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<AiAnswerProfileDto[]> {
  const rows = await db.all<AiAnswerProfileRow>(
    `SELECT * FROM ai_answer_profiles
     WHERE tenant_id = ? AND project_id = ?
     ORDER BY created_at ASC, id ASC`,
    [tenantId, projectId],
  );
  return rows.map(serializeProfile);
}

export async function createProfile(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  actorId: string,
  body: Record<string, unknown>,
  now = new Date(),
): Promise<AiAnswerProfileDto> {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new AiAnswerError(422, "invalid_name", "name is required");
  const slug = slugify(typeof body.slug === "string" && body.slug.trim() ? body.slug : name);
  if (!slug) throw new AiAnswerError(422, "invalid_slug", "valid slug is required");
  const mode = String(body.mode ?? "builtin_rag") as AiAnswerProfileMode;
  if (!PROFILE_MODES.has(mode)) {
    throw new AiAnswerError(422, "invalid_mode", `unsupported mode: ${mode}`);
  }
  const protocol = String(
    body.external_protocol ?? "verqua_ai_answer_v1_sse",
  ) as AiAnswerExternalProtocol;
  if (!EXTERNAL_PROTOCOLS.has(protocol)) {
    throw new AiAnswerError(422, "invalid_protocol", `unsupported protocol: ${protocol}`);
  }
  const existing = await db.get<AiAnswerProfileRow>(
    `SELECT * FROM ai_answer_profiles WHERE project_id = ? AND slug = ?`,
    [projectId, slug],
  );
  if (existing) {
    throw new AiAnswerError(409, "duplicate_slug", `profile "${slug}" already exists`);
  }
  const id = randomId("aap");
  const nowIso = now.toISOString();
  const externalAuth =
    typeof body.external_auth_header === "string" && body.external_auth_header.trim()
      ? await encryptSecret(encryptionKey, body.external_auth_header.trim())
      : null;
  const triggerPolicy = {
    ...DEFAULT_TRIGGER_POLICY,
    ...(body.trigger_policy && typeof body.trigger_policy === "object"
      ? (body.trigger_policy as TriggerPolicyConfig)
      : {}),
  };
  const guardrails = {
    ...DEFAULT_AI_ANSWER_GUARDRAILS,
    ...(body.guardrails && typeof body.guardrails === "object"
      ? (body.guardrails as AiAnswerGuardrailsConfig)
      : {}),
  };
  await db.run(
    `INSERT INTO ai_answer_profiles
      (id, tenant_id, project_id, slug, name, description, mode, external_endpoint_url,
       external_protocol, encrypted_external_auth, trigger_policy_json, guardrails_json,
       enabled, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      projectId,
      slug,
      name,
      typeof body.description === "string" ? body.description.trim() : null,
      mode,
      typeof body.external_endpoint_url === "string" && body.external_endpoint_url.trim()
        ? body.external_endpoint_url.trim()
        : null,
      protocol,
      externalAuth,
      JSON.stringify(triggerPolicy),
      JSON.stringify(guardrails),
      body.enabled !== undefined ? (body.enabled ? 1 : 0) : 1,
      actorId,
      nowIso,
      nowIso,
    ],
  );
  const created = await db.get<AiAnswerProfileRow>(
    `SELECT * FROM ai_answer_profiles WHERE id = ?`,
    [id],
  );
  return serializeProfile(created!);
}

export async function updateProfile(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  profileId: string,
  body: Record<string, unknown>,
  now = new Date(),
): Promise<AiAnswerProfileDto> {
  const row = await db.get<AiAnswerProfileRow>(
    `SELECT * FROM ai_answer_profiles WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [profileId, tenantId, projectId],
  );
  if (!row) throw new AiAnswerError(404, "profile_not_found", "profile not found");
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : row.name;
  const description =
    body.description !== undefined
      ? typeof body.description === "string"
        ? body.description.trim()
        : null
      : row.description;
  const mode =
    typeof body.mode === "string" && PROFILE_MODES.has(body.mode as AiAnswerProfileMode)
      ? body.mode
      : row.mode;
  const protocol =
    typeof body.external_protocol === "string" &&
    EXTERNAL_PROTOCOLS.has(body.external_protocol as AiAnswerExternalProtocol)
      ? body.external_protocol
      : row.external_protocol;
  const externalEndpointUrl =
    body.external_endpoint_url !== undefined
      ? typeof body.external_endpoint_url === "string" && body.external_endpoint_url.trim()
        ? body.external_endpoint_url.trim()
        : null
      : row.external_endpoint_url;
  const encryptedExternalAuth =
    body.external_auth_header !== undefined
      ? typeof body.external_auth_header === "string" && body.external_auth_header.trim()
        ? await encryptSecret(encryptionKey, body.external_auth_header.trim())
        : null
      : row.encrypted_external_auth;
  const triggerPolicyJson =
    body.trigger_policy && typeof body.trigger_policy === "object"
      ? JSON.stringify({
          ...DEFAULT_TRIGGER_POLICY,
          ...safeJsonParse<TriggerPolicyConfig>(row.trigger_policy_json, {}),
          ...(body.trigger_policy as TriggerPolicyConfig),
        })
      : row.trigger_policy_json;
  const guardrailsJson =
    body.guardrails && typeof body.guardrails === "object"
      ? JSON.stringify({
          ...DEFAULT_AI_ANSWER_GUARDRAILS,
          ...safeJsonParse<AiAnswerGuardrailsConfig>(row.guardrails_json, {}),
          ...(body.guardrails as AiAnswerGuardrailsConfig),
        })
      : row.guardrails_json;
  const enabled = body.enabled !== undefined ? Boolean(body.enabled) : Boolean(row.enabled);
  await db.run(
    `UPDATE ai_answer_profiles
     SET name = ?, description = ?, mode = ?, external_endpoint_url = ?, external_protocol = ?,
         encrypted_external_auth = ?, trigger_policy_json = ?, guardrails_json = ?,
         enabled = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [
      name,
      description,
      mode,
      externalEndpointUrl,
      protocol,
      encryptedExternalAuth,
      triggerPolicyJson,
      guardrailsJson,
      enabled ? 1 : 0,
      now.toISOString(),
      profileId,
      tenantId,
      projectId,
    ],
  );
  const updated = await db.get<AiAnswerProfileRow>(
    `SELECT * FROM ai_answer_profiles WHERE id = ?`,
    [profileId],
  );
  return serializeProfile(updated!);
}

export async function testExternalProfileConnection(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  profileId: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ healthy: boolean; latency_ms: number; preview: string; error?: string }> {
  const row = await db.get<AiAnswerProfileRow>(
    `SELECT * FROM ai_answer_profiles WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [profileId, tenantId, projectId],
  );
  if (!row) throw new AiAnswerError(404, "profile_not_found", "profile not found");
  if (!row.external_endpoint_url) {
    return {
      healthy: false,
      latency_ms: 0,
      preview: "",
      error: "external_endpoint_url is not configured",
    };
  }
  const authHeader = await maybeDecrypt(encryptionKey, row.encrypted_external_auth);
  const started = Date.now();
  let preview = "";
  let error: string | undefined;
  for await (const ev of streamExternalAiAnswer({
    endpointUrl: row.external_endpoint_url,
    protocol: row.external_protocol as AiAnswerExternalProtocol,
    authHeader,
    query: "健康检查：降噪耳机如何选购",
    traceId: `probe_${randomId("tr")}`,
    citations: [],
    timeoutMs: 3000,
    fetchImpl,
  })) {
    if (ev.kind === "delta") preview += ev.text;
    else if (ev.kind === "error") error = `${ev.code}: ${ev.message}`;
  }
  return {
    healthy: !error,
    latency_ms: Math.max(0, Date.now() - started),
    preview: preview.slice(0, 240),
    ...(error ? { error } : {}),
  };
}

export async function buildDeliveredAiAnswerConfig(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  options: {
    profileSlug?: string | null;
    profileId?: string | null;
    versionId?: string | null;
    now?: Date;
  } = {},
): Promise<DeliveredAiAnswerConfig> {
  const capCheck = await checkProjectAiCapability(db, tenantId, projectId, "search_ai_answer");
  if (!capCheck.allowed && !options.versionId) {
    return { enabled: false };
  }

  let profileRow: AiAnswerProfileRow | null | undefined = null;
  if (options.profileId) {
    profileRow = await db.get<AiAnswerProfileRow>(
      `SELECT * FROM ai_answer_profiles WHERE id = ? AND tenant_id = ? AND project_id = ?`,
      [options.profileId, tenantId, projectId],
    );
  } else if (options.profileSlug) {
    profileRow = await db.get<AiAnswerProfileRow>(
      `SELECT * FROM ai_answer_profiles WHERE slug = ? AND tenant_id = ? AND project_id = ?`,
      [options.profileSlug, tenantId, projectId],
    );
  } else {
    profileRow = await db.get<AiAnswerProfileRow>(
      `SELECT * FROM ai_answer_profiles
       WHERE tenant_id = ? AND project_id = ? AND enabled = 1
       ORDER BY CASE WHEN active_version_id IS NOT NULL THEN 0 ELSE 1 END ASC, created_at ASC
       LIMIT 1`,
      [tenantId, projectId],
    );
  }

  if (!profileRow || (!profileRow.enabled && !options.versionId)) {
    return { enabled: false };
  }

  let versionRow: AiAnswerVersionRow | null | undefined = null;
  if (options.versionId) {
    versionRow = await db.get<AiAnswerVersionRow>(
      `SELECT * FROM ai_answer_versions WHERE id = ? AND tenant_id = ? AND project_id = ?`,
      [options.versionId, tenantId, projectId],
    );
  } else if (profileRow.active_version_id) {
    versionRow = await db.get<AiAnswerVersionRow>(
      `SELECT * FROM ai_answer_versions WHERE id = ? AND tenant_id = ?`,
      [profileRow.active_version_id, tenantId],
    );
  }

  const sourceRows = await db.all<AiAnswerKnowledgeSourceRow>(
    `SELECT * FROM ai_answer_knowledge_sources
     WHERE tenant_id = ? AND project_id = ? AND enabled = 1
     ORDER BY created_at ASC`,
    [tenantId, projectId],
  );
  const knowledgeSources: KnowledgeSourceRuntimeConfig[] = await Promise.all(
    sourceRows.map(async (row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      source_type: row.source_type as AiAnswerKnowledgeSourceKind,
      provider_preset: row.provider_preset as AiAnswerProviderPreset,
      endpoint_url: row.endpoint_url,
      auth_header: await maybeDecrypt(encryptionKey, row.encrypted_auth_header),
      enabled: Boolean(row.enabled),
      config: safeJsonParse<Record<string, unknown>>(row.config_json, {}),
    })),
  );

  const dayUtc = (options.now ?? new Date()).toISOString().slice(0, 10);
  const usageRow = await db.get<AiAnswerUsageDailyRow>(
    `SELECT * FROM ai_answer_usage_daily
     WHERE project_id = ? AND profile_id = ? AND day_utc = ?`,
    [projectId, profileRow.id, dayUtc],
  );

  const externalAuth = await maybeDecrypt(encryptionKey, profileRow.encrypted_external_auth);
  const versionRows = await db.all<AiAnswerVersionRow>(
    `SELECT * FROM ai_answer_versions
     WHERE tenant_id = ? AND project_id = ? AND profile_id = ?
       AND status IN ('active', 'published_experiment')
     ORDER BY seq DESC`,
    [tenantId, projectId, profileRow.id],
  );
  const versionsMap: NonNullable<DeliveredAiAnswerConfig["versions"]> = {};
  for (const vr of versionRows) {
    versionsMap[vr.version] = {
      version: vr.version,
      system_prompt: vr.system_prompt || DEFAULT_SYSTEM_PROMPT,
      user_template: vr.user_template || DEFAULT_USER_TEMPLATE,
      context_strategy: safeJsonParse<AiAnswerContextStrategy>(vr.context_strategy_json, {}),
      model_config: safeJsonParse<AiAnswerModelConfig>(vr.model_config_json, {}),
      trigger_policy: {
        ...DEFAULT_TRIGGER_POLICY,
        ...safeJsonParse<TriggerPolicyConfig>(vr.trigger_policy_snapshot_json, {}),
      },
      guardrails: {
        ...DEFAULT_AI_ANSWER_GUARDRAILS,
        ...safeJsonParse<AiAnswerGuardrailsConfig>(vr.guardrails_snapshot_json, {}),
      },
    };
  }
  const triggerPolicy = versionRow
    ? {
        ...DEFAULT_TRIGGER_POLICY,
        ...safeJsonParse<TriggerPolicyConfig>(versionRow.trigger_policy_snapshot_json, {}),
      }
    : {
        ...DEFAULT_TRIGGER_POLICY,
        ...safeJsonParse<TriggerPolicyConfig>(profileRow.trigger_policy_json, {}),
      };
  const guardrails = versionRow
    ? {
        ...DEFAULT_AI_ANSWER_GUARDRAILS,
        ...safeJsonParse<AiAnswerGuardrailsConfig>(versionRow.guardrails_snapshot_json, {}),
      }
    : {
        ...DEFAULT_AI_ANSWER_GUARDRAILS,
        ...safeJsonParse<AiAnswerGuardrailsConfig>(profileRow.guardrails_json, {}),
      };

  return {
    enabled: Boolean(capCheck.allowed && profileRow.enabled),
    version: versionRow?.version ?? profileRow.active_version ?? null,
    updated_at: versionRow?.updated_at ?? profileRow.updated_at,
    profile: {
      id: profileRow.id,
      slug: profileRow.slug,
      name: profileRow.name,
      mode: profileRow.mode as AiAnswerProfileMode,
      external_endpoint_url: profileRow.external_endpoint_url,
      external_protocol: profileRow.external_protocol as AiAnswerExternalProtocol,
      external_auth_header: externalAuth,
      active_version: versionRow?.version ?? profileRow.active_version ?? null,
      system_prompt: versionRow?.system_prompt || DEFAULT_SYSTEM_PROMPT,
      user_template: versionRow?.user_template || DEFAULT_USER_TEMPLATE,
      context_strategy: versionRow
        ? safeJsonParse<AiAnswerContextStrategy>(versionRow.context_strategy_json, {})
        : {},
      model_config: versionRow
        ? safeJsonParse<AiAnswerModelConfig>(versionRow.model_config_json, {})
        : {},
      trigger_policy: triggerPolicy,
      guardrails,
      enabled: Boolean(profileRow.enabled),
    },
    versions: versionsMap,
    knowledge_sources: knowledgeSources,
    usage_today: {
      tokens_used: usageRow?.tokens_used ?? 0,
      cost_usd: usageRow?.cost_usd ?? 0,
    },
  };
}

export async function computeAiAnswerDeliveryEtag(
  config: DeliveredAiAnswerConfig,
): Promise<string> {
  const sanitized = {
    enabled: config.enabled,
    version: config.version ?? null,
    updated_at: config.updated_at ?? null,
    sources: (config.knowledge_sources ?? []).map((s) => `${s.id}:${s.enabled}`).join(","),
    versions: Object.keys(config.versions ?? {}).sort().join(","),
    profile: config.profile ? `${config.profile.id}:${config.profile.mode}` : null,
  };
  const hash = await sha256Hex(JSON.stringify(sanitized));
  return `"aa-${hash.slice(0, 16)}"`;
}

export async function recordAiAnswerUsage(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  profileId: string,
  delta: { triggered: boolean; abstained: boolean; tokens: number; costUsd: number },
  now = new Date(),
): Promise<void> {
  const dayUtc = now.toISOString().slice(0, 10);
  await db.run(
    `INSERT INTO ai_answer_usage_daily
       (id, tenant_id, project_id, profile_id, day_utc, requests, triggered, abstained, tokens_used, cost_usd, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id, profile_id, day_utc)
     DO UPDATE SET
       requests = requests + 1,
       triggered = triggered + excluded.triggered,
       abstained = abstained + excluded.abstained,
       tokens_used = tokens_used + excluded.tokens_used,
       cost_usd = cost_usd + excluded.cost_usd,
       updated_at = excluded.updated_at`,
    [
      randomId("aau"),
      tenantId,
      projectId,
      profileId,
      dayUtc,
      delta.triggered ? 1 : 0,
      delta.abstained ? 1 : 0,
      delta.tokens,
      delta.costUsd,
      now.toISOString(),
    ],
  );
}
