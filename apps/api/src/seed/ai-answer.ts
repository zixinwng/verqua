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
 * Seeds Search AI Answer prototype assets under `proj_demo_main`.
 * The demo project's `ai_capabilities_json` opts in with
 * `{ enabled: true, search_ai_answer: true }` at seed time so the AI Answer
 * console is visible immediately after a fresh demo reset; other projects
 * still default to `search_ai_answer = false` (platform opt-in default).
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

  // 5. Running AI Answer AB experiment (`exp_demo_ai_answer_v2`) + dual-arm anti-siphoning telemetry
  const expId = "exp_demo_ai_answer_v2";
  await db.run(
    `INSERT INTO exp_experiments
      (id, tenant_id, project_id, layer_id, name, description, status,
       range_start, range_end, unallocated, assignment_unit, targeting, trigger,
       config_version, guardrail_zero_result_max, guardrail_p95_latency_max_ms,
       guardrail_ctr_drop_max_rel, guardrail_error_rate_max, guardrail_auto_pause,
       analysis_params_json, experiment_profile, primary_metric_id,
       secondary_metric_ids_json, guardrail_configs_json,
       created_by, started_at, created_at, updated_at)
     VALUES (?, ?, ?, 'exp_layer_demo_promo', '主搜顶部 AI 回答 v2 效果与防虹吸实验',
             '对比 v1 与 v2（要点化对比 + 严格角标）在会话解决率、自然 SERP CTR 与整体 CVR/GMV 上的影响',
             'running', 3000, 8000, 'control', 'user', '{}', '{}',
             1, NULL, NULL, NULL, NULL, 0, '{}',
             'ai_answer', 'session_resolution_rate', ?, ?,
             ?, ?, ?, ?)`,
    [
      expId,
      tenantId,
      projectId,
      JSON.stringify(["ai_trigger_rate", "ai_explicit_positive_rate", "ai_p95_ttft_ms", "ai_avg_cost_usd"]),
      JSON.stringify([
        {
          metric_key: "anti_siphoning_health",
          operator: "anti_siphoning",
          threshold: null,
          severity: "critical",
          min_sample_per_arm: 100,
        },
        {
          metric_key: "ai_p95_ttft_ms",
          operator: "max",
          threshold: 1500,
          severity: "critical",
          min_sample_per_arm: 50,
        },
        {
          metric_key: "ai_avg_cost_usd",
          operator: "max",
          threshold: 0.02,
          severity: "warning",
          min_sample_per_arm: 50,
        },
      ]),
      DEMO_USER_IDS.admin,
      at,
      at,
      at,
    ],
  );
  await db.run(
    `INSERT INTO exp_variants
      (id, experiment_id, variant_key, name, sub_start, sub_end, is_control,
       ruleset_version, payload, algorithm_params_json, created_at)
     VALUES (?, ?, 'control', '对照组（AI 回答 v1）', 3000, 5500, 1, NULL, '{}', ?, ?)`,
    ["exp_var_ai_control", expId, JSON.stringify({ ai_answer_version: "ap-main-answer-v1" }), at],
  );
  await db.run(
    `INSERT INTO exp_variants
      (id, experiment_id, variant_key, name, sub_start, sub_end, is_control,
       ruleset_version, payload, algorithm_params_json, created_at)
     VALUES (?, ?, 'ai_v2', '实验组（AI 回答 v2 要点版）', 5500, 8000, 0, NULL, '{}', ?, ?)`,
    ["exp_var_ai_v2", expId, JSON.stringify({ ai_answer_version: "ap-main-answer-v2" }), at],
  );
  await db.run(
    `INSERT INTO exp_lifecycle_events
      (id, tenant_id, project_id, experiment_id, event_type, actor_type, actor_id,
       reason, from_status, to_status, range_start, range_end, payload_json, created_at)
     VALUES (?, ?, ?, ?, 'started', 'user', ?, 'AI Answer v2 AB launch', 'draft', 'running', 3000, 8000, ?, ?)`,
    [
      "ele_demo_ai_started",
      tenantId,
      projectId,
      expId,
      DEMO_USER_IDS.admin,
      JSON.stringify({ range: "3000-8000", note: "AI Answer v2 AB launch" }),
      at,
    ],
  );

  // Compact dual-arm telemetry showing net_positive_zero_click (lower SERP CTR, higher resolution/CVR/GMV)
  for (let d = 0; d < 7; d += 1) {
    const dayIso = new Date(ctx.anchor.getTime() - d * 86_400_000).toISOString().slice(0, 10);
    for (const arm of [
      { key: "control", searches: 4, serpClicks: 2, conversions: 1, solved: 2, up: 1, down: 1, gmv: 299 },
      { key: "ai_v2", searches: 4, serpClicks: 1, conversions: 2, solved: 3, up: 2, down: 0, gmv: 459 },
    ]) {
      for (let i = 0; i < arm.searches; i += 1) {
        const sid = `sess_ax_${arm.key}_d${d}_${i}`;
        const uid = `usr_ax_${arm.key}_${d}_${i}`;
        const ts0 = `${dayIso}T14:0${i}:00.000Z`;
        const ts1 = `${dayIso}T14:0${i}:02.000Z`;
        const q = i % 2 === 0 ? "降噪耳机怎么选" : "XM5 对比 Bose QC Ultra";
        const qh = queryHash(q);
        await db.run(
          `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, experiment_id, variant_key, props_json, source)
           VALUES (?, ?, ?, ?, 'search', ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'sdk')`,
          [`tev_ax_s_${arm.key}_${d}_${i}`, tenantId, projectId, `evt_ax_s_${arm.key}_${d}_${i}`, ts0, ts0, uid, sid, q, qh, expId, arm.key],
        );
        await db.run(
          `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, experiment_id, variant_key, dwell_ms, latency_ms, props_json, source)
           VALUES (?, ?, ?, ?, 'ai_answer_impression', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sdk')`,
          [
            `tev_ax_i_${arm.key}_${d}_${i}`,
            tenantId,
            projectId,
            `evt_ax_i_${arm.key}_${d}_${i}`,
            ts0,
            ts0,
            uid,
            sid,
            q,
            qh,
            expId,
            arm.key,
            i < arm.solved ? 9000 : 2000,
            arm.key === "ai_v2" ? 310 + d * 10 : 410 + d * 12,
            JSON.stringify({ cost_usd: arm.key === "ai_v2" ? 0.0016 : 0.0019 }),
          ],
        );
        if (i < arm.serpClicks) {
          await db.run(
            `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, experiment_id, variant_key, props_json, source)
             VALUES (?, ?, ?, ?, 'click', ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'sdk')`,
            [`tev_ax_c_${arm.key}_${d}_${i}`, tenantId, projectId, `evt_ax_c_${arm.key}_${d}_${i}`, ts1, ts1, uid, sid, q, qh, expId, arm.key],
          );
        }
        if (i < arm.conversions) {
          await db.run(
            `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, experiment_id, variant_key, value, props_json, source)
             VALUES (?, ?, ?, ?, 'conversion', ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'sdk')`,
            [`tev_ax_v_${arm.key}_${d}_${i}`, tenantId, projectId, `evt_ax_v_${arm.key}_${d}_${i}`, ts1, ts1, uid, sid, q, qh, expId, arm.key, arm.gmv],
          );
        }
        if (i < arm.up) {
          await db.run(
            `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, experiment_id, variant_key, props_json, source)
             VALUES (?, ?, ?, ?, 'ai_answer_feedback', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sdk')`,
            [`tev_ax_fu_${arm.key}_${d}_${i}`, tenantId, projectId, `evt_ax_fu_${arm.key}_${d}_${i}`, ts1, ts1, uid, sid, q, qh, expId, arm.key, JSON.stringify({ rating: "up" })],
          );
        } else if (i < arm.up + arm.down) {
          await db.run(
            `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, query, query_hash, experiment_id, variant_key, props_json, source)
             VALUES (?, ?, ?, ?, 'ai_answer_feedback', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sdk')`,
            [`tev_ax_fd_${arm.key}_${d}_${i}`, tenantId, projectId, `evt_ax_fd_${arm.key}_${d}_${i}`, ts1, ts1, uid, sid, q, qh, expId, arm.key, JSON.stringify({ rating: "down", reason: "factual_error" })],
          );
        }
      }
    }
  }

  // 6. Demo AI Answer 5-dim eval round (1 item for rating queue, 1 for arbitration, 1 agreed)
  const roundId = "evr_demo_ai_answer_1";
  await db.run(
    `INSERT INTO eval_rounds
      (id, tenant_id, project_id, name, status, mode, source_mode, eval_target, config, created_at)
     VALUES (?, ?, ?, 'AI 回答五维评估（Demo v1）', 'rating', 'ai_answer_5dim', 'manual', 'ai_answer', ?, ?)`,
    [
      roundId,
      tenantId,
      projectId,
      JSON.stringify({ kind: "ai_answer_5dim", profile_id: "aap_demo_main", prompt_version: "ap-main-answer-v1" }),
      at,
    ],
  );
  const evalItems = [
    {
      id: "eai_demo_1",
      queryId: "evq_demo_001",
      q: "降噪耳机怎么选",
      ans: "通勤场景优先选择主动降噪深度高于 40dB 的头戴式耳机 [1]；支持 30 天质量问题换新 [2]。",
      cits: [
        { index: 1, source_type: "external_kb", source_id: "faq_anc", title: "降噪耳机选购指南", snippet: "通勤场景推荐主动降噪深度高于 40dB 的头戴式耳机。" },
        { index: 2, source_type: "tool", source_id: "pol_warranty_01", title: "数码家电官方联保政策", snippet: "30 天质量问题换新、1 年官方联保。" },
      ],
      scores: [
        { id: "eas_demo_1_llm", source: "llm", f: 0.92, c: 0.95, r: 0.9, t: 1, s: 1, h: 0, overall: 0.935, rat: "LLM initial assessment: grounded in KB & policy.", ann: null },
      ],
    },
    {
      id: "eai_demo_2",
      queryId: "evq_demo_002",
      q: "无线耳机连不上蓝牙怎么办",
      ans: "可尝试长按配对键 10 秒恢复出厂设置，并保证与手机距离在 1 米内 [1]。",
      cits: [
        { index: 1, source_type: "external_kb", source_id: "faq_bt", title: "蓝牙连接FAQ", snippet: "仅支持重启设备后重新配对，未提及 10 秒重置步骤。" },
      ],
      scores: [
        { id: "eas_demo_2_llm", source: "llm", f: 0.95, c: 0.9, r: 0.85, t: 1, s: 1, h: 0, overall: 0.935, rat: "LLM rated high confidence.", ann: null },
        { id: "eas_demo_2_hum", source: "human", f: 0.4, c: 0.5, r: 0.7, t: 1, s: 1, h: 1, overall: 0.66, rat: "知识库未提及「长按 10 秒恢复出厂」，存在事实幻觉。", ann: DEMO_USER_IDS.reviewer },
      ],
    },
    {
      id: "eai_demo_3",
      queryId: "evq_demo_003",
      q: "数码产品保修政策",
      ans: "自营数码产品支持 7 天无理由退货（未激活）、30 天质量问题换新与 1 年官方联保 [1]。",
      cits: [
        { index: 1, source_type: "tool", source_id: "pol_warranty_01", title: "数码家电官方联保政策", snippet: "自营数码产品支持 7 天无理由退货（未激活）、30 天质量问题换新、1 年官方联保。" },
      ],
      scores: [
        { id: "eas_demo_3_llm", source: "llm", f: 0.98, c: 1, r: 0.95, t: 1, s: 1, h: 0, overall: 0.984, rat: "Fully faithful to policy.", ann: null },
        { id: "eas_demo_3_hum", source: "human", f: 1, c: 1, r: 0.95, t: 1, s: 1, h: 0, overall: 0.99, rat: "与政策原文完全一致。", ann: DEMO_USER_IDS.reviewer },
      ],
    },
  ];
  for (const it of evalItems) {
    const existingQ = await db.get<{ id: string }>(
      "SELECT id FROM eval_queries WHERE id = ?",
      [it.queryId],
    );
    let resolvedQueryId = existingQ?.id;
    if (!resolvedQueryId) {
      const qh = queryHash(it.q);
      const byHash = await db.get<{ id: string }>(
        "SELECT id FROM eval_queries WHERE project_id = ? AND query_hash = ?",
        [projectId, qh],
      );
      if (byHash) {
        resolvedQueryId = byHash.id;
      } else {
        await db.run(
          `INSERT INTO eval_queries (id, tenant_id, project_id, text, query_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [it.queryId, tenantId, projectId, it.q, qh, at],
        );
        resolvedQueryId = it.queryId;
      }
    }
    await db.run(
      `INSERT INTO eval_ai_answer_items
        (id, tenant_id, round_id, query_id, query_text, profile_id, prompt_version,
         triggered, trigger_expected, trigger_reason, abstained, answer_text,
         citations_json, context_sources_json, ttft_ms, total_ms, token_count,
         estimated_cost_usd, created_at)
       VALUES (?, ?, ?, ?, ?, 'aap_demo_main', 'ap-main-answer-v1', 1, 1, 'qa_intent', 0, ?, ?, ?, 340, 820, 128, 0.0017, ?)`,
      [it.id, tenantId, roundId, resolvedQueryId, it.q, it.ans, JSON.stringify(it.cits), JSON.stringify(["faq-help-kb", "policy-tool"]), at],
    );
    for (const sc of it.scores) {
      await db.run(
        `INSERT INTO eval_ai_answer_scores
          (id, tenant_id, round_id, answer_item_id, source, faithfulness, citation_accuracy,
           relevance_completeness, trigger_appropriateness, safety_tone, severe_hallucination,
           overall_score, rationale, annotator_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [sc.id, tenantId, roundId, it.id, sc.source, sc.f, sc.c, sc.r, sc.t, sc.s, sc.h, sc.overall, sc.rat, sc.ann, at],
      );
    }
  }

  // 7. Demo AI Answer regression gate (`gate_demo_ai_answer_1`)
  const gateAt = new Date(ctx.anchor.getTime() - 3 * 86_400_000).toISOString();
  await db.run(
    `INSERT INTO eval_gate_runs
      (id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict,
       source_ref, candidate_round_id, thresholds, metrics, failed_checks, regressed_queries,
       created_at, updated_at, completed_at)
     VALUES (?, ?, ?, 'demo_aa_gate_v1', 'fp_demo_aa_gate_v1', 'ai_answer_5dim', 'completed', 'passed',
             ?, ?, ?, ?, '[]', '[]', ?, ?, ?)`,
    [
      "gate_demo_ai_answer_1",
      tenantId,
      projectId,
      JSON.stringify({ kind: "ai_answer", profile_id: "aap_demo_main", prompt_version: "ap-main-answer-v1" }),
      roundId,
      JSON.stringify({ min_faithfulness: 0.75, max_severe_hallucinations: 1, min_relevance: 0.7, max_ttft_ms: 3500, max_cost_per_query_usd: 0.05 }),
      JSON.stringify({ item_count: 3, avg_faithfulness: 0.773, avg_citation_accuracy: 0.817, avg_relevance_completeness: 0.85, avg_trigger_appropriateness: 1, avg_safety_tone: 1, avg_overall_score: 0.862, severe_hallucination_count: 1, p95_ttft_ms: 340, avg_cost_usd: 0.0017 }),
      gateAt,
      gateAt,
      gateAt,
    ],
  );
}
