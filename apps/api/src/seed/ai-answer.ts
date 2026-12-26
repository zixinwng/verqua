import type { PlatformDatabase } from "@verqua/platform";
import {
  DEFAULT_AI_ANSWER_GUARDRAILS,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_TRIGGER_POLICY,
  DEFAULT_USER_TEMPLATE,
} from "@verqua/runtime";
import { queryHash } from "@verqua/shared";
import { DEMO_PROJECT_ID, DEMO_USER_IDS, type DemoSeedContext } from "./constants.js";

/**
 * Seeds Search AI Answer prototype assets under `proj_demo_main` while keeping
 * `proj_demo_main.ai_capabilities.search_ai_answer = false` by default so the
 * pure-search experience remains 100% zero-intrusion until toggled on.
 */
export async function seedAiAnswerData(
  db: PlatformDatabase,
  ctx: DemoSeedContext,
): Promise<void> {
  const { tenantId } = ctx.ids;
  const projectId = DEMO_PROJECT_ID;
  const existing = await db.get<{ id: string }>(
    "SELECT id FROM ai_answer_profiles WHERE id = ?",
    ["aap_demo_main"],
  );
  if (existing) return;

  const at = ctx.at;

  // 1. Three multi-source knowledge providers
  const sources = [
    {
      id: "aks_demo_serp",
      slug: "serp-top-k",
      name: "SERP 商品证据源",
      source_type: "serp_top_k",
      provider_preset: "verqua_kb_v1",
      config: { top_k: 5, weight: 1, field_whitelist: ["brand", "category", "price", "battery"] },
    },
    {
      id: "aks_demo_faq_kb",
      slug: "faq-help-kb",
      name: "外部帮助与选品 FAQ 知识库",
      source_type: "external_http_retriever",
      provider_preset: "verqua_kb_v1",
      config: {
        top_k: 4,
        weight: 1.2,
        entries: [
          {
            id: "kb_headphone_01",
            title: "降噪耳机通勤选购指南",
            url: "https://help.example.test/docs/anc-guide",
            snippet: "通勤场景建议优先关注低频主动降噪深度（≥40dB）、耳压舒适度与 25h 以上综合续航；Sony XM5 偏轻盈通勤，Bose QC Ultra 偏强降噪与空间音频。",
            keywords: ["降噪", "耳机", "通勤", "怎么选", "对比", "xm5", "bose"],
          },
          {
            id: "kb_bluetooth_02",
            title: "无线耳机蓝牙配对与断连排查",
            url: "https://help.example.test/docs/bt-reset",
            snippet: "若耳机连不上蓝牙：1) 删除手机端已配对记录；2) 长按电源键/配对键 7 秒进入配对模式；3) 重置耳机固件并远离 2.4G 强干扰源。",
            keywords: ["蓝牙", "配对", "连不上", "断连", "怎么办", "故障"],
          },
          {
            id: "kb_phone_case_03",
            title: "手机壳材质与防摔等级对比",
            url: "https://help.example.test/docs/case-compare",
            snippet: "液态硅胶手感柔和但易沾灰；凯夫拉/芳纶纤维轻薄散热好但边角缓冲较弱；TPU+PC 气囊防摔壳适合日常防跌落。",
            keywords: ["手机壳", "防摔", "材质", "对比", "区别", "推荐"],
          },
        ],
      },
    },
    {
      id: "aks_demo_policy_tool",
      slug: "policy-tool",
      name: "售后与保修政策工具源",
      source_type: "structured_tool_source",
      provider_preset: "custom_json",
      config: {
        top_k: 2,
        weight: 1.15,
        entries: [
          {
            id: "pol_warranty_01",
            title: "数码家电官方联保政策",
            url: "https://help.example.test/policy/warranty",
            snippet: "自营数码产品支持 7 天无理由退货（未激活）、30 天质量问题换新、1 年官方联保。",
            keywords: ["保修", "售后", "退货", "换新", "维修", "政策"],
          },
        ],
      },
    },
  ];

  for (const s of sources) {
    await db.run(
      `INSERT INTO ai_answer_knowledge_sources
        (id, tenant_id, project_id, slug, name, source_type, provider_preset, config_json,
         enabled, last_health_status, last_latency_ms, last_checked_at, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'healthy', 18, ?, ?, ?, ?)`,
      [
        s.id,
        tenantId,
        projectId,
        s.slug,
        s.name,
        s.source_type,
        s.provider_preset,
        JSON.stringify(s.config),
        at,
        DEMO_USER_IDS.admin,
        at,
        at,
      ],
    );
  }

  // 2. Main AI Answer Profile
  await db.run(
    `INSERT INTO ai_answer_profiles
      (id, tenant_id, project_id, slug, name, description, mode, external_protocol,
       active_version_id, active_version, trigger_policy_json, guardrails_json,
       enabled, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'main-answer', '主搜顶部 AI 回答', '多源证据（SERP + 外部 FAQ 知识库 + 政策工具）零阻塞流式回答配置',
             'builtin_rag', 'verqua_ai_answer_v1_sse', 'aav_demo_v1', 'ap-main-answer-v1',
             ?, ?, 1, ?, ?, ?)`,
    [
      "aap_demo_main",
      tenantId,
      projectId,
      JSON.stringify(DEFAULT_TRIGGER_POLICY),
      JSON.stringify(DEFAULT_AI_ANSWER_GUARDRAILS),
      DEMO_USER_IDS.admin,
      at,
      at,
    ],
  );

  // 3. Three immutable Prompt versions (v1 active, v2 pending_approval, v3 draft)
  const versions = [
    {
      id: "aav_demo_v1",
      version: "ap-main-answer-v1",
      seq: 1,
      status: "active",
      system_prompt: DEFAULT_SYSTEM_PROMPT,
      submitted_by: DEMO_USER_IDS.reviewer,
      approved_by: DEMO_USER_IDS.admin,
      published_at: at,
    },
    {
      id: "aav_demo_v2",
      version: "ap-main-answer-v2",
      seq: 2,
      status: "pending_approval",
      system_prompt: `${DEFAULT_SYSTEM_PROMPT}\n请优先用 3 条以内要点呈现对比结论，避免营销修饰词。`,
      submitted_by: DEMO_USER_IDS.reviewer,
      approved_by: null,
      published_at: null,
    },
    {
      id: "aav_demo_v3",
      version: "ap-main-answer-v3",
      seq: 3,
      status: "draft",
      system_prompt: `${DEFAULT_SYSTEM_PROMPT}\n对于售后保修问题，务必明确标注退换时间窗口与联保期限 [n]。`,
      submitted_by: null,
      approved_by: null,
      published_at: null,
    },
  ];

  for (const v of versions) {
    await db.run(
      `INSERT INTO ai_answer_versions
        (id, tenant_id, project_id, profile_id, version, seq, status,
         system_prompt, user_template, context_strategy_json, model_config_json,
         trigger_policy_snapshot_json, guardrails_snapshot_json,
         submitted_by, submitted_at, approved_by, approved_at, published_at,
         created_by, created_at, updated_at)
       VALUES (?, ?, ?, 'aap_demo_main', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        v.id,
        tenantId,
        projectId,
        v.version,
        v.seq,
        v.status,
        v.system_prompt,
        DEFAULT_USER_TEMPLATE,
        JSON.stringify({ source_slugs: ["serp-top-k", "faq-help-kb", "policy-tool"], serp_top_k: 5 }),
        JSON.stringify({ temperature: 0.2, max_tokens: 512 }),
        JSON.stringify(DEFAULT_TRIGGER_POLICY),
        JSON.stringify(DEFAULT_AI_ANSWER_GUARDRAILS),
        v.submitted_by,
        v.submitted_by ? at : null,
        v.approved_by,
        v.approved_by ? at : null,
        v.published_at,
        DEMO_USER_IDS.reviewer,
        at,
        at,
      ],
    );
  }

  // 4. 7 days of realistic AI Answer telemetry events (session resolution & feedback)
  const queries = [
    { q: "降噪耳机怎么选", solved: true },
    { q: "XM5 对比 Bose QC Ultra", solved: true },
    { q: "无线耳机连不上蓝牙怎么办", solved: false, reason: "missing_info" },
    { q: "数码产品保修政策", solved: true },
    { q: "防摔手机壳材质对比", solved: false, reason: "factual_error" },
  ];
  for (let d = 0; d < 7; d += 1) {
    const dayDate = new Date(ctx.anchor.getTime() - d * 86_400_000);
    const dayIso = dayDate.toISOString().slice(0, 10);
    for (let i = 0; i < queries.length; i += 1) {
      const sample = queries[i]!;
      const sid = `sess_aa_d${d}_q${i}`;
      const qHash = queryHash(sample.q);
      const t0 = `${dayIso}T10:0${i}:00.000Z`;
      const t1 = `${dayIso}T10:0${i}:01.000Z`;
      const t2 = `${dayIso}T10:0${i}:06.000Z`;
      await db.run(
        `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, dwell_ms, latency_ms, props_json, source)
         VALUES (?, ?, ?, ?, 'ai_answer_impression', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sdk')`,
        [
          `tev_aa_imp_${d}_${i}`,
          tenantId,
          projectId,
          `evt_aa_imp_${d}_${i}`,
          t0,
          t0,
          `usr_aa_${i}`,
          sid,
          sample.q,
          qHash,
          sample.solved ? 8500 : 1800,
          360 + d * 15 + i * 25,
          JSON.stringify({ ttft_ms: 360 + d * 15 + i * 25, cost_usd: 0.0018, prompt_version: "ap-main-answer-v1" }),
        ],
      );
      if (sample.solved) {
        await db.run(
          `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, props_json, source)
           VALUES (?, ?, ?, ?, 'ai_answer_citation_click', ?, ?, ?, ?, ?, ?, '{}', 'sdk')`,
          [`tev_aa_cit_${d}_${i}`, tenantId, projectId, `evt_aa_cit_${d}_${i}`, t1, t1, `usr_aa_${i}`, sid, sample.q, qHash],
        );
        await db.run(
          `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, props_json, source)
           VALUES (?, ?, ?, ?, 'ai_answer_feedback', ?, ?, ?, ?, ?, ?, ?, 'sdk')`,
          [`tev_aa_fb_${d}_${i}`, tenantId, projectId, `evt_aa_fb_${d}_${i}`, t2, t2, `usr_aa_${i}`, sid, sample.q, qHash, JSON.stringify({ rating: "up" })],
        );
      } else {
        await db.run(
          `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, props_json, source)
           VALUES (?, ?, ?, ?, 'ai_answer_feedback', ?, ?, ?, ?, ?, ?, ?, 'sdk')`,
          [`tev_aa_fb_${d}_${i}`, tenantId, projectId, `evt_aa_fb_${d}_${i}`, t1, t1, `usr_aa_${i}`, sid, sample.q, qHash, JSON.stringify({ rating: "down", reason: sample.reason })],
        );
        await db.run(
          `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, props_json, source)
           VALUES (?, ?, ?, ?, 'search', ?, ?, ?, ?, ?, ?, '{}', 'sdk')`,
          [`tev_aa_ref_${d}_${i}`, tenantId, projectId, `evt_aa_ref_${d}_${i}`, t2, t2, `usr_aa_${i}`, sid, `${sample.q} 详细教程`, queryHash(`${sample.q} 详细教程`)],
        );
      }
    }
  }
}
