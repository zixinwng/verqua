import {
  DEMO_PASSWORD_HASH_ITERATIONS,
  hashPassword,
  type PlatformDatabase,
} from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_ANNOTATOR_EMAIL,
  DEMO_CHANGE_ACTIVATE_ID,
  DEMO_CHANGE_REJECT_ID,
  DEMO_CHANGE_SYNC_ID,
  DEMO_ENABLED_MODULES,
  DEMO_MAIN_CONNECTOR_ID,
  DEMO_OPS_EMAIL,
  DEMO_PIPELINE_SEMANTIC_V1,
  DEMO_PROJECT_ID,
  DEMO_RELEASE_V1,
  DEMO_REVIEWER_EMAIL,
  DEMO_SHOP_PROJECT_ID,
  DEMO_SHOP_RELEASE_V1,
  DEMO_STAGING_CONNECTOR_ID,
  DEMO_TENANT_ID,
  DEMO_TENANT_NAME,
  DEMO_TENANT_SLUG,
  DEMO_USER_IDS,
  DEMO_WAREHOUSE_SOURCE_ID,
  DEMO_REALTIME_SOURCE_ID,
  type DemoSeedContext,
  type DemoSeedIds,
} from "./constants.js";
import { insertBatch } from "./insert.js";
import { DAY_MS, dayStartAgo, HOUR_MS, utcDayBucket } from "./prng.js";

export interface EnsureDemoPlatformResult {
  ids: DemoSeedIds;
  created: boolean;
}

function isoAtDay(anchor: Date, days: number, hour = 10, minute = 0): string {
  return new Date(dayStartAgo(anchor, days).getTime() + hour * HOUR_MS + minute * 60_000).toISOString();
}

export async function ensureDemoPlatform(
  tx: PlatformDatabase,
  input: { anchor: Date; demoSearchUrl: string },
): Promise<EnsureDemoPlatformResult> {
  const { anchor, demoSearchUrl } = input;
  const at = anchor.toISOString();
  const existing = await tx.get<{ id: string }>(
    "SELECT id FROM tenants WHERE slug = ?",
    [DEMO_TENANT_SLUG],
  );
  if (existing) {
    const rows = await tx.all<{ id: string; email: string }>(
      "SELECT id, email FROM users WHERE email IN (?, ?, ?, ?)",
      [DEMO_ADMIN_EMAIL, DEMO_REVIEWER_EMAIL, DEMO_ANNOTATOR_EMAIL, DEMO_OPS_EMAIL],
    );
    const byEmail = new Map(rows.map((row) => [row.email, row.id] as const));
    return {
      created: false,
      ids: {
        tenantId: existing.id,
        adminId: byEmail.get(DEMO_ADMIN_EMAIL) ?? DEMO_USER_IDS.admin,
        reviewerId: byEmail.get(DEMO_REVIEWER_EMAIL) ?? DEMO_USER_IDS.reviewer,
        annotatorId: byEmail.get(DEMO_ANNOTATOR_EMAIL) ?? DEMO_USER_IDS.annotator,
        opsId: byEmail.get(DEMO_OPS_EMAIL) ?? DEMO_USER_IDS.ops,
      },
    };
  }

  const tenantId = DEMO_TENANT_ID;
  const passwordHash = await hashPassword("verqua123", DEMO_PASSWORD_HASH_ITERATIONS);
  const createdAt = isoAtDay(anchor, 13, 8, 0);

  await tx.run(
    `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      tenantId,
      DEMO_TENANT_SLUG,
      DEMO_TENANT_NAME,
      JSON.stringify(DEMO_ENABLED_MODULES),
      "{}",
      createdAt,
      at,
    ],
  );

  const users: Array<[string, string, string]> = [
    [DEMO_USER_IDS.admin, DEMO_ADMIN_EMAIL, "Demo Admin"],
    [DEMO_USER_IDS.reviewer, DEMO_REVIEWER_EMAIL, "Demo Reviewer"],
    [DEMO_USER_IDS.annotator, DEMO_ANNOTATOR_EMAIL, "Demo Annotator"],
    [DEMO_USER_IDS.ops, DEMO_OPS_EMAIL, "Demo Ops"],
  ];
  for (const [userId, email, name] of users) {
    await tx.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      [userId, email, name, passwordHash, createdAt],
    );
  }

  const memberships: Array<[string, string, string]> = [
    [DEMO_USER_IDS.admin, "owner", "mem_demo_admin"],
    [DEMO_USER_IDS.reviewer, "editor", "mem_demo_reviewer"],
    [DEMO_USER_IDS.annotator, "viewer", "mem_demo_annotator"],
    [DEMO_USER_IDS.ops, "admin", "mem_demo_ops"],
  ];
  for (const [userId, role, membershipId] of memberships) {
    await tx.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      [membershipId, tenantId, userId, role, createdAt],
    );
  }

  const connectorConfig = JSON.stringify(
    demoSearchUrl ? { baseUrl: demoSearchUrl, mode: "http" } : { mode: "in-process" },
  );
  await tx.run(
    `INSERT INTO connectors
      (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_MAIN_CONNECTOR_ID,
      tenantId,
      "demo-main-search",
      "demo",
      connectorConfig,
      null,
      true,
      createdAt,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO connectors
      (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_STAGING_CONNECTOR_ID,
      tenantId,
      "demo-staging-search",
      "demo",
      connectorConfig,
      null,
      false,
      createdAt,
      at,
    ],
  );

  await tx.run(
    `INSERT INTO projects
      (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
       field_mapping_json, approval_policy_json, ai_capabilities_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    [
      DEMO_PROJECT_ID,
      tenantId,
      "main-search",
      "主搜",
      "电商主搜核心场景",
      DEMO_MAIN_CONNECTOR_ID,
      DEMO_STAGING_CONNECTOR_ID,
      JSON.stringify({ title: "title", category: "category", price: "price" }),
      "{}",
      JSON.stringify({ enabled: true, search_ai_answer: true }),
      true,
      createdAt,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO projects
      (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
       field_mapping_json, approval_policy_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    [
      DEMO_SHOP_PROJECT_ID,
      tenantId,
      "shop-search",
      "商家搜索",
      "店铺与品牌直达搜索场景",
      DEMO_MAIN_CONNECTOR_ID,
      DEMO_STAGING_CONNECTOR_ID,
      JSON.stringify({ title: "title", shop_id: "shop_id" }),
      "{}",
      false,
      createdAt,
      at,
    ],
  );

  const projectMemberships: Array<[string, string, string, string]> = [
    ["pmem_demo_reviewer_main", DEMO_PROJECT_ID, DEMO_USER_IDS.reviewer, "editor"],
    ["pmem_demo_reviewer_shop", DEMO_SHOP_PROJECT_ID, DEMO_USER_IDS.reviewer, "viewer"],
    ["pmem_demo_annotator_main", DEMO_PROJECT_ID, DEMO_USER_IDS.annotator, "annotator"],
  ];
  for (const [membershipId, projectId, userId, role] of projectMemberships) {
    await tx.run(
      `INSERT INTO project_memberships
        (id, tenant_id, project_id, user_id, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [membershipId, tenantId, projectId, userId, role, isoAtDay(anchor, 10), isoAtDay(anchor, 10)],
    );
  }

  return {
    created: true,
    ids: {
      tenantId,
      adminId: DEMO_USER_IDS.admin,
      reviewerId: DEMO_USER_IDS.reviewer,
      annotatorId: DEMO_USER_IDS.annotator,
      opsId: DEMO_USER_IDS.ops,
    },
  };
}

export async function seedPlatformGovernance(
  tx: PlatformDatabase,
  ctx: DemoSeedContext,
): Promise<void> {
  const existing = await tx.get<{ id: string }>(
    "SELECT id FROM gateway_nodes WHERE tenant_id = ? LIMIT 1",
    [ctx.ids.tenantId],
  );
  if (existing) return;

  const { anchor, ids } = ctx;
  const tenantId = ids.tenantId;
  const blocklistVersion = "gb-org1-p1";

  /* Gateway nodes ---------------------------------------------------- */
  const gatewayNodes: Array<{
    id: string;
    nodeId: string;
    host: string;
    adminUrl: string;
    projectSlugs: string[];
    activeVersions: Record<string, string>;
    blocklistVersion: string;
    failOpen: number;
    totalRequests: number;
    heartbeat: string;
    createdAt: string;
  }> = [
    {
      id: "gwn_demo_prod_east_1",
      nodeId: "gw-prod-cn-east-1",
      host: "gw-prod-cn-east-1.verqua.internal:8787",
      adminUrl: "http://gw-prod-cn-east-1.verqua.internal:8788",
      projectSlugs: ["main-search", "shop-search"],
      activeVersions: {
        "main-search": DEMO_RELEASE_V1,
        "shop-search": DEMO_SHOP_RELEASE_V1,
        pipeline: DEMO_PIPELINE_SEMANTIC_V1,
      },
      blocklistVersion,
      failOpen: 3,
      totalRequests: 184200,
      heartbeat: new Date(anchor.getTime() - 60_000).toISOString(),
      createdAt: isoAtDay(anchor, 13, 9, 0),
    },
    {
      id: "gwn_demo_prod_east_2",
      nodeId: "gw-prod-cn-east-2",
      host: "gw-prod-cn-east-2.verqua.internal:8787",
      adminUrl: "http://gw-prod-cn-east-2.verqua.internal:8788",
      projectSlugs: ["main-search", "shop-search"],
      activeVersions: {
        "main-search": DEMO_RELEASE_V1,
        "shop-search": DEMO_SHOP_RELEASE_V1,
        pipeline: DEMO_PIPELINE_SEMANTIC_V1,
      },
      blocklistVersion,
      failOpen: 1,
      totalRequests: 169540,
      heartbeat: new Date(anchor.getTime() - 75_000).toISOString(),
      createdAt: isoAtDay(anchor, 13, 9, 5),
    },
    {
      id: "gwn_demo_staging_01",
      nodeId: "gw-staging-01",
      host: "gw-staging-01.verqua.internal:8787",
      adminUrl: "http://gw-staging-01.verqua.internal:8788",
      projectSlugs: ["main-search"],
      activeVersions: {
        "main-search": "rp-main-search-main-v0",
        pipeline: "pl-default-v1",
      },
      blocklistVersion: "gb-org-v1",
      failOpen: 0,
      totalRequests: 12480,
      heartbeat: isoAtDay(anchor, 2, 10, 0),
      createdAt: isoAtDay(anchor, 13, 9, 10),
    },
  ];
  for (const node of gatewayNodes) {
    await tx.run(
      `INSERT INTO gateway_nodes
        (id, tenant_id, node_id, host, admin_url, project_slugs_json, active_versions_json,
         blocklist_version, fail_open_count, total_requests, last_heartbeat_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        node.id,
        tenantId,
        node.nodeId,
        node.host,
        node.adminUrl,
        JSON.stringify(node.projectSlugs),
        JSON.stringify(node.activeVersions),
        node.blocklistVersion,
        node.failOpen,
        node.totalRequests,
        node.heartbeat,
        node.createdAt,
      ],
    );
  }

  /* API tokens ------------------------------------------------------- */
  const tokens = [
    {
      id: "tok_demo_gateway",
      name: "gateway-prod-runtime",
      secret: "vqt_demo_gateway_prod_runtime_2026",
      scopes: ["delivery:read", "experiments:read", "experiments:write", "cases:ingest"],
      createdAt: isoAtDay(anchor, 13, 10, 0),
      revokedAt: null as string | null,
    },
    {
      id: "tok_demo_ci_legacy",
      name: "ci-gate-legacy",
      secret: "vqt_demo_ci_gate_legacy_2025",
      scopes: ["delivery:read", "eval:write"],
      createdAt: isoAtDay(anchor, 12, 10, 0),
      revokedAt: isoAtDay(anchor, 8, 15, 0),
    },
  ];
  for (const token of tokens) {
    await tx.run(
      `INSERT INTO api_tokens
        (id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      [
        token.id,
        tenantId,
        token.name,
        sha256Hex(token.secret),
        token.secret.slice(0, 12),
        JSON.stringify(token.scopes),
        token.revokedAt,
        ids.adminId,
        token.createdAt,
      ],
    );
  }

  /* Outbound webhook + deliveries ----------------------------------- */
  await tx.run(
    `INSERT INTO outbound_webhooks
      (id, tenant_id, name, url, events, encrypted_secret, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "whk_demo_alert",
      tenantId,
      "搜索质量告警群（示例）",
      "https://hooks.example.com/verqua/search-quality-alerts",
      JSON.stringify(["experiment.guardrail_breached", "eval.gate_failed"]),
      "demo-encrypted-webhook-secret",
      false,
      isoAtDay(anchor, 10, 11, 0),
    ],
  );
  const deliveries: Array<{
    id: string;
    deliveryId: string;
    event: string;
    status: string;
    createdAt: string;
  }> = [
    {
      id: "whr_demo_001",
      deliveryId: "whd_demo_delivery_001",
      event: "experiment.guardrail_breached",
      status: "delivered",
      createdAt: isoAtDay(anchor, 1, 16, 20),
    },
    {
      id: "whr_demo_002",
      deliveryId: "whd_demo_delivery_002",
      event: "eval.gate_failed",
      status: "failed",
      createdAt: isoAtDay(anchor, 3, 12, 5),
    },
    {
      id: "whr_demo_003",
      deliveryId: "whd_demo_delivery_003",
      event: "eval.gate_failed",
      status: "delivered",
      createdAt: isoAtDay(anchor, 5, 14, 40),
    },
  ];
  for (const delivery of deliveries) {
    await tx.run(
      `INSERT INTO webhook_deliveries
        (id, tenant_id, delivery_id, source, event, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        delivery.id,
        tenantId,
        delivery.deliveryId,
        "platform",
        delivery.event,
        delivery.status,
        delivery.createdAt,
        new Date(Date.parse(delivery.createdAt) + 7 * DAY_MS).toISOString(),
      ],
    );
  }

  /* Change requests -------------------------------------------------- */
  await tx.run(
    `INSERT INTO change_requests
      (id, tenant_id, project_id, kind, risk_level, title, summary, diff_json, payload_json,
       proposer_type, proposer_id, status, expires_at, decided_by, decided_at, decision_note,
       applied_by, applied_at, apply_result_json, apply_error, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_CHANGE_ACTIVATE_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "telemetry.source.activate",
      "high",
      "激活遥测拉数源：实时点击流拉数源（待启用）",
      "将主搜项目的实时点击流 HTTP Pull 拉数源从草稿态切换为生效态，开始按小时拉取外部查询指标。",
      JSON.stringify({
        status: { before: "draft", after: "active" },
        source_name: { before: "实时点击流拉数源（待启用）", after: "实时点击流拉数源（待启用）" },
        source_id: DEMO_REALTIME_SOURCE_ID,
      }),
      JSON.stringify({
        source_id: DEMO_REALTIME_SOURCE_ID,
        source_name: "实时点击流拉数源（待启用）",
      }),
      "user",
      ids.opsId,
      "pending",
      new Date(anchor.getTime() + 48 * HOUR_MS).toISOString(),
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      "demo-cr-activate-realtime",
      isoAtDay(anchor, 1, 9, 20),
      isoAtDay(anchor, 1, 9, 20),
    ],
  );
  await tx.run(
    `INSERT INTO change_requests
      (id, tenant_id, project_id, kind, risk_level, title, summary, diff_json, payload_json,
       proposer_type, proposer_id, status, expires_at, decided_by, decided_at, decision_note,
       applied_by, applied_at, apply_result_json, apply_error, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_CHANGE_SYNC_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "telemetry.source.sync",
      "medium",
      "同步主搜数仓离线查询指标（日级）",
      "审批通过后对已生效的数仓离线查询指标源执行一次只读窗口拉数，并写入 pull 汇总快照。",
      JSON.stringify({
        window: {
          before: "—",
          after: `${utcDayBucket(dayStartAgo(anchor, 8))} ~ ${utcDayBucket(dayStartAgo(anchor, 1))}`,
        },
        granularity: { before: "—", after: "day" },
        source_id: DEMO_WAREHOUSE_SOURCE_ID,
      }),
      JSON.stringify({
        source_id: DEMO_WAREHOUSE_SOURCE_ID,
        from: utcDayBucket(dayStartAgo(anchor, 8)),
        to: utcDayBucket(dayStartAgo(anchor, 1)),
        granularity: "day",
      }),
      "user",
      ids.adminId,
      "applied",
      isoAtDay(anchor, 7, 18, 0),
      ids.opsId,
      isoAtDay(anchor, 7, 9, 0),
      "已确认只读窗口与数据源权限",
      ids.opsId,
      isoAtDay(anchor, 7, 9, 5),
      JSON.stringify({
        source_id: DEMO_WAREHOUSE_SOURCE_ID,
        run_id: "tsr_demo_sync_001",
        status: "success",
        rows_upserted: 28,
      }),
      null,
      "demo-cr-sync-warehouse",
      isoAtDay(anchor, 7, 8, 30),
      isoAtDay(anchor, 7, 9, 5),
    ],
  );
  await tx.run(
    `INSERT INTO change_requests
      (id, tenant_id, project_id, kind, risk_level, title, summary, diff_json, payload_json,
       proposer_type, proposer_id, status, expires_at, decided_by, decided_at, decision_note,
       applied_by, applied_at, apply_result_json, apply_error, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_CHANGE_REJECT_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "rules.blocklist.disable",
      "high",
      "停用主搜默认全局黑名单",
      "请求临时停用组织级全局黑名单以排查违禁测试词拦截行为；因涉及合规基线被管理员驳回。",
      JSON.stringify({
        status: { before: "active", after: "disabled" },
        blocklist_version: { before: blocklistVersion, after: "disabled" },
      }),
      JSON.stringify({
        project_id: DEMO_PROJECT_ID,
        scope: "org",
        blocklist_version: blocklistVersion,
      }),
      "user",
      ids.opsId,
      "rejected",
      isoAtDay(anchor, 4, 12, 0),
      ids.adminId,
      isoAtDay(anchor, 4, 14, 30),
      "组织级黑名单为合规基线，不允许整体停用；如需调整请按条目提交评审",
      null,
      null,
      null,
      null,
      "demo-cr-disable-blocklist",
      isoAtDay(anchor, 4, 10, 15),
      isoAtDay(anchor, 4, 14, 30),
    ],
  );

  /* Audit logs (18 entries across 14 days) --------------------------- */
  const audits: Array<{
    offset: number;
    hour: number;
    minute: number;
    actorId: string | null;
    actorType: string;
    action: string;
    resourceType: string;
    resourceId: string;
    detail: Record<string, unknown>;
  }> = [
    { offset: 13, hour: 10, minute: 5, actorId: ids.adminId, actorType: "user", action: "telemetry.source.created", resourceType: "telemetry_source", resourceId: DEMO_WAREHOUSE_SOURCE_ID, detail: { project_id: DEMO_PROJECT_ID, name: "数仓离线查询指标（日级）", kind: "http_pull" } },
    { offset: 12, hour: 9, minute: 30, actorId: ids.adminId, actorType: "user", action: "eval.round.created", resourceType: "eval_round", resourceId: "evr_demo_baseline", detail: { project_id: DEMO_PROJECT_ID, name: "v1-基线评测" } },
    { offset: 11, hour: 15, minute: 10, actorId: ids.reviewerId, actorType: "user", action: "eval.calibration.completed", resourceType: "eval_calibration_run", resourceId: "evcal_demo_v1", detail: { project_id: DEMO_PROJECT_ID, kappa: 0.63, ece: 0.11 } },
    { offset: 10, hour: 11, minute: 0, actorId: ids.adminId, actorType: "user", action: "member.created", resourceType: "member", resourceId: ids.annotatorId, detail: { email: DEMO_ANNOTATOR_EMAIL, role: "viewer" } },
    { offset: 10, hour: 14, minute: 20, actorId: ids.adminId, actorType: "user", action: "connector.updated", resourceType: "connector", resourceId: DEMO_MAIN_CONNECTOR_ID, detail: { fields: ["config"], base_url_changed: false } },
    { offset: 9, hour: 9, minute: 15, actorId: ids.adminId, actorType: "user", action: "experiment.started", resourceType: "experiment", resourceId: "exp_demo_search_rank", detail: { project_id: DEMO_PROJECT_ID, range: "0-10000" } },
    { offset: 2, hour: 16, minute: 40, actorId: ids.adminId, actorType: "user", action: "webhook.created", resourceType: "outbound_webhook", resourceId: "whk_demo_alert", detail: { events: ["experiment.guardrail_breached", "eval.gate_failed"], enabled: false } },
    { offset: 8, hour: 10, minute: 50, actorId: ids.reviewerId, actorType: "user", action: "cases.cluster.attributed", resourceType: "case_cluster", resourceId: "clu_demo_phone_case", detail: { project_id: DEMO_PROJECT_ID, root_cause_category: "tokenization" } },
    { offset: 1, hour: 8, minute: 15, actorId: ids.adminId, actorType: "user", action: "api_token.revoked", resourceType: "api_token", resourceId: "tok_demo_ci_legacy", detail: { name: "ci-gate-legacy" } },
    { offset: 7, hour: 10, minute: 35, actorId: ids.adminId, actorType: "user", action: "eval.gate.completed", resourceType: "eval_gate_run", resourceId: "gate_demo_v1_pass", detail: { project_id: DEMO_PROJECT_ID, verdict: "pass", candidate_ndcg: 0.842 } },
    { offset: 7, hour: 11, minute: 20, actorId: ids.reviewerId, actorType: "user", action: "rules.release.approved", resourceType: "rule_release", resourceId: DEMO_RELEASE_V1, detail: { project_id: DEMO_PROJECT_ID, ruleset_version: DEMO_RELEASE_V1 } },
    { offset: 7, hour: 11, minute: 45, actorId: ids.reviewerId, actorType: "user", action: "rules.release.published", resourceType: "rule_release", resourceId: DEMO_RELEASE_V1, detail: { project_id: DEMO_PROJECT_ID, gate_run_id: "gate_demo_v1_pass" } },
    { offset: 7, hour: 18, minute: 10, actorId: ids.opsId, actorType: "user", action: "experiment.concluded", resourceType: "experiment", resourceId: "exp_demo_synonym_v1", detail: { decision: "rollout", variant_key: "v1", human_confirmed: true } },
    { offset: 6, hour: 9, minute: 40, actorId: ids.adminId, actorType: "user", action: "experiment.started", resourceType: "experiment", resourceId: "exp_demo_mobile_boost", detail: { project_id: DEMO_PROJECT_ID, range: "0-3000" } },
    { offset: 5, hour: 2, minute: 10, actorId: ids.opsId, actorType: "user", action: "telemetry.source.synced", resourceType: "telemetry_source", resourceId: DEMO_WAREHOUSE_SOURCE_ID, detail: { run_id: "tsr_demo_sync_001", rows_upserted: 28, granularity: "day" } },
    { offset: 4, hour: 14, minute: 30, actorId: ids.adminId, actorType: "user", action: "change_request.rejected", resourceType: "change_request", resourceId: DEMO_CHANGE_REJECT_ID, detail: { kind: "rules.blocklist.disable", note: "组织级黑名单为合规基线，不允许整体停用" } },
    { offset: 3, hour: 17, minute: 5, actorId: ids.opsId, actorType: "user", action: "experiment.paused", resourceType: "experiment", resourceId: "exp_demo_mobile_boost", detail: { reason: "大促预热窗口结束，样本量暂不足以判定胜负" } },
    { offset: 1, hour: 9, minute: 20, actorId: ids.opsId, actorType: "user", action: "change_request.created", resourceType: "change_request", resourceId: DEMO_CHANGE_ACTIVATE_ID, detail: { kind: "telemetry.source.activate", risk_level: "high" } },
  ];
  const auditRows = audits.map((entry, index) => [
    `aud_demo_${String(index + 1).padStart(3, "0")}`,
    tenantId,
    entry.actorId,
    entry.actorType,
    entry.action,
    entry.resourceType,
    entry.resourceId,
    JSON.stringify(entry.detail),
    index === audits.length - 1
      ? new Date(anchor.getTime() - 30 * 60_000).toISOString()
      : isoAtDay(anchor, entry.offset, entry.hour, entry.minute),
  ]);
  await insertBatch(
    tx,
    "audit_logs",
    ["id", "tenant_id", "actor_id", "actor_type", "action", "resource_type", "resource_id", "detail", "created_at"],
    auditRows,
  );
}
