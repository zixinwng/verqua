import { randomId, type PlatformDatabase } from "@verqua/platform";
import { buildAiAnswerRoutingBrief } from "@verqua/cases";
import { queryHash } from "@verqua/shared";

export type AiAnswerRootCause =
  | "retrieval_context_missing"
  | "trigger_mismatch"
  | "prompt_defect"
  | "model_capability_gap";

function classifyRootCause(input: {
  signal: string;
  citationCount: number;
  faithfulness?: number | null;
  query: string;
}): { category: AiAnswerRootCause; severity: "low" | "medium" | "high" | "critical"; title: string; summary: string } {
  if (input.signal === "ai_answer_trigger_mismatch") {
    return {
      category: "trigger_mismatch",
      severity: "medium",
      title: "AI 回答触发误判簇",
      summary: "触发策略放行了不适合出 AI 回答的精准词，或遗漏了高价值问答词。",
    };
  }
  if (input.citationCount === 0 || input.signal === "retrieval_context_missing") {
    return {
      category: "retrieval_context_missing",
      severity: "high",
      title: "AI 回答多源证据缺失簇",
      summary: "SERP 召回或外部知识库缺少相关文档，导致拒答或低忠实度回答。",
    };
  }
  if (/(对比|区别|还是|\bvs\b|compare)/iu.test(input.query)) {
    return {
      category: "model_capability_gap",
      severity: "medium",
      title: "AI 回答复杂对比推理受限簇",
      summary: "多对象对比或复杂推理场景超出当前轻量模型能力，建议对比高阶模型或外部专有 RAG。",
    };
  }
  return {
    category: "prompt_defect",
    severity:
      typeof input.faithfulness === "number" && input.faithfulness < 0.45
        ? "critical"
        : "high",
    title: "AI 回答 Prompt 指令缺陷 / 幻觉簇",
    summary: "证据已在上下文中，但模型未严格遵守逐句引文与拒答约束。",
  };
}

export async function patrolAiAnswerBadcases(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    days?: number;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const days = Math.max(1, Math.min(90, input.days ?? 7));
  const fromIso = new Date(now.getTime() - days * 86_400_000).toISOString();

  // 1. Scan telemetry negative feedback events
  const fbRows = await db.all<{
    query: string | null;
    props_json: string | null;
    occurred_at: string;
  }>(
    `SELECT query, props_json, occurred_at
     FROM tel_events
     WHERE tenant_id = ? AND project_id = ? AND event_name = 'ai_answer_feedback'
       AND occurred_at >= ?
     ORDER BY occurred_at DESC LIMIT 200`,
    [input.tenantId, input.projectId, fromIso],
  );

  // 2. Scan eval low faithfulness / trigger mismatch items
  const evalRows = await db
    .all<{
      query_text: string;
      citations_json: string;
      faithfulness: number;
      trigger_appropriateness: number;
      severe_hallucination: number | boolean;
    }>(
      `SELECT i.query_text, i.citations_json, s.faithfulness, s.trigger_appropriateness, s.severe_hallucination
       FROM eval_ai_answer_items i
       INNER JOIN eval_ai_answer_scores s ON s.answer_item_id = i.id
       WHERE i.tenant_id = ? AND i.created_at >= ?
         AND (s.severe_hallucination = 1 OR s.faithfulness < 0.8 OR s.trigger_appropriateness < 1)
       ORDER BY s.faithfulness ASC LIMIT 100`,
      [input.tenantId, fromIso],
    )
    .catch(() => []);

  const candidates: Array<{
    query: string;
    signal: string;
    citationCount: number;
    faithfulness: number | null;
    description: string;
  }> = [];

  for (const row of fbRows) {
    if (!row.query?.trim()) continue;
    let props: Record<string, unknown> = {};
    try {
      props = JSON.parse(row.props_json ?? "{}") as Record<string, unknown>;
    } catch {
      props = {};
    }
    const rating = props.rating;
    if (rating !== "down" && rating !== "negative" && rating !== -1 && rating !== 0) continue;
    candidates.push({
      query: row.query.trim(),
      signal: props.reason === "wrong_trigger" ? "ai_answer_trigger_mismatch" : "ai_answer_unsolved",
      citationCount: props.reason === "missing_info" ? 0 : 1,
      faithfulness: null,
      description: `Negative AI Answer feedback (${String(props.reason ?? "unsolved")})`,
    });
  }

  for (const row of evalRows) {
    let citations: unknown[] = [];
    try {
      citations = JSON.parse(row.citations_json) as unknown[];
    } catch {
      citations = [];
    }
    const signal =
      row.trigger_appropriateness < 1
        ? "ai_answer_trigger_mismatch"
        : "ai_answer_hallucination";
    candidates.push({
      query: row.query_text,
      signal,
      citationCount: citations.length,
      faithfulness: row.faithfulness,
      description: `Offline 5-dim eval alert (faithfulness=${row.faithfulness}, severe=${Boolean(row.severe_hallucination)})`,
    });
  }

  let createdCases = 0;
  const touchedClusters = new Map<string, { category: AiAnswerRootCause; queries: string[] }>();

  for (const cand of candidates) {
    const qHash = queryHash(cand.query);
    const existing = await db.get<{ id: string }>(
      `SELECT id FROM case_items
       WHERE tenant_id = ? AND project_id = ? AND query_hash = ? AND signal_type = ?`,
      [input.tenantId, input.projectId, qHash, cand.signal],
    );
    if (existing) continue;

    const meta = classifyRootCause({
      signal: cand.signal,
      citationCount: cand.citationCount,
      faithfulness: cand.faithfulness,
      query: cand.query,
    });

    // Ensure or reuse an open cluster for this root cause
    const clusterKey = `clu_aa_${input.projectId}_${meta.category}`;
    const clusterExists = await db.get<{ id: string }>(
      `SELECT id FROM case_clusters WHERE id = ? AND tenant_id = ?`,
      [clusterKey, input.tenantId],
    );
    if (!clusterExists) {
      await db.run(
        `INSERT INTO case_clusters
          (id, tenant_id, project_id, cluster_key, title, status, signal_bucket, root_cause_category,
           root_cause_summary, severity, severity_source, affected_pv, case_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'attributed', 'feedback', ?, ?, ?, 'derived', 0, 0, ?, ?)`,
        [
          clusterKey,
          input.tenantId,
          input.projectId,
          clusterKey,
          meta.title,
          meta.category,
          meta.summary,
          meta.severity,
          nowIso,
          nowIso,
        ],
      );
    }

    await db.run(
      `INSERT INTO case_items
        (id, tenant_id, project_id, cluster_id, query, query_hash, source, signal_type,
         severity, status, affected_pv, description, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'online_signal', ?, ?, 'attributed', 1, ?, ?, ?)`,
      [
        randomId("cas"),
        input.tenantId,
        input.projectId,
        clusterKey,
        cand.query,
        qHash,
        cand.signal,
        meta.severity,
        cand.description,
        nowIso,
        nowIso,
      ],
    );
    createdCases += 1;

    await db.run(
      `UPDATE case_clusters
       SET case_count = (SELECT COUNT(*) FROM case_items WHERE cluster_id = ?),
           affected_pv = (SELECT COALESCE(SUM(affected_pv), 0) FROM case_items WHERE cluster_id = ?),
           updated_at = ?
       WHERE id = ?`,
      [clusterKey, clusterKey, nowIso, clusterKey],
    );

    const entry = touchedClusters.get(clusterKey) ?? { category: meta.category, queries: [] };
    entry.queries.push(cand.query);
    touchedClusters.set(clusterKey, entry);
  }

  return {
    scanned_candidates: candidates.length,
    created_cases: createdCases,
    clusters_updated: touchedClusters.size,
  };
}

export async function listAiAnswerBadcaseClusters(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
) {
  const clusters = await db.all<{
    id: string;
    title: string;
    status: string;
    root_cause_category: string;
    root_cause_summary: string | null;
    severity: string;
    affected_pv: number;
    case_count: number;
    updated_at: string;
  }>(
    `SELECT id, title, status, root_cause_category, root_cause_summary, severity, affected_pv, case_count, updated_at
     FROM case_clusters
     WHERE tenant_id = ? AND project_id = ?
       AND root_cause_category IN ('retrieval_context_missing', 'trigger_mismatch', 'prompt_defect', 'model_capability_gap')
     ORDER BY affected_pv DESC, updated_at DESC`,
    [tenantId, projectId],
  );

  const items = [];
  for (const c of clusters) {
    const members = await db.all<{ query: string }>(
      `SELECT DISTINCT query FROM case_items WHERE cluster_id = ? LIMIT 10`,
      [c.id],
    );
    const queries = members.map((m) => m.query);
    items.push({
      ...c,
      queries,
      ai_answer_brief: buildAiAnswerRoutingBrief(c.id, c.root_cause_category, queries),
    });
  }
  return items;
}
