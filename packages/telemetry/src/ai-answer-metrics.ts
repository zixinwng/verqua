/**
 * Session-level resolution rate & AI Answer engagement aggregation (AA-05).
 * Reads directly from `tel_events` within UTC `[from, to)`.
 * Returns `known: false` without fabricating zeros when no data exists.
 */

import type { TelemetryRuntime } from "./model.js";

export interface AiAnswerResolutionInput {
  tenantId: string;
  projectId: string;
  days?: number;
  from?: string;
  to?: string;
  experimentId?: string;
}

export interface AiAnswerDailyMetricPoint {
  day: string;
  searches: number;
  ai_impressions: number;
  citation_clicks: number;
  thumbs_up: number;
  thumbs_down: number;
  solved_sessions: number;
  unsolved_sessions: number;
  session_resolution_rate: number | null;
}

export interface AiAnswerResolutionMetrics {
  known: boolean;
  window: { from: string; to: string; days: number };
  total_searches: number;
  ai_impressions: number;
  ai_abstained: number;
  trigger_rate: number | null;
  expands: number;
  copies: number;
  citation_clicks: number;
  citation_ctr: number | null;
  thumbs_up: number;
  thumbs_down: number;
  explicit_positive_rate: number | null;
  feedback_reasons: Record<string, number>;
  sessions_evaluated: number;
  solved_sessions: number;
  unsolved_sessions: number;
  reformulated_sessions: number;
  session_resolution_rate: number | null;
  query_reformulation_rate: number | null;
  avg_ttft_ms: number | null;
  p95_ttft_ms: number | null;
  avg_cost_usd: number | null;
  serp_ctr: number | null;
  overall_cvr: number | null;
  daily_series: AiAnswerDailyMetricPoint[];
  by_variant?: Record<
    string,
    {
      searches: number;
      ai_impressions: number;
      trigger_rate: number | null;
      citation_clicks: number;
      thumbs_up: number;
      thumbs_down: number;
      session_resolution_rate: number | null;
      query_reformulation_rate: number | null;
      serp_ctr: number | null;
      overall_cvr: number | null;
      gmv: number;
      avg_ttft_ms: number | null;
      avg_cost_usd: number | null;
    }
  >;
}

interface RawEventRow {
  event_name: string;
  occurred_at: string;
  unit_id: string;
  session_id: string | null;
  query: string | null;
  query_hash: string | null;
  dwell_ms: number | null;
  latency_ms: number | null;
  value: number | null;
  variant_key: string | null;
  props_json: string | null;
}

function parseProps(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function safeRate(num: number, den: number): number | null {
  if (den <= 0) return null;
  return Math.round((num / den) * 10000) / 10000;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)]! * 10) / 10;
}

function resolveWindow(input: AiAnswerResolutionInput, now: Date) {
  const days = Math.max(1, Math.min(90, input.days ?? 7));
  if (input.from && input.to) {
    return { from: input.from, to: input.to, days };
  }
  const endDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const startDay = endDay - days * 86_400_000;
  return {
    from: new Date(startDay).toISOString(),
    to: new Date(endDay).toISOString(),
    days,
  };
}

interface SessionEval {
  solved: boolean;
  unsolved: boolean;
  reformulated: boolean;
}

function evaluateSessions(events: RawEventRow[]): {
  sessions: Map<string, SessionEval>;
  dailyCounts: Map<string, { solved: number; unsolved: number }>;
} {
  const grouped = new Map<string, RawEventRow[]>();
  for (const ev of events) {
    const day = ev.occurred_at.slice(0, 10);
    const key = ev.session_id ? `s:${ev.session_id}` : `u:${ev.unit_id}:${day}`;
    const list = grouped.get(key);
    if (list) list.push(ev);
    else grouped.set(key, [ev]);
  }

  const sessions = new Map<string, SessionEval>();
  const dailyCounts = new Map<string, { solved: number; unsolved: number }>();

  for (const [key, list] of grouped.entries()) {
    const ordered = [...list].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    const hasAiImp = ordered.some((e) => {
      if (e.event_name !== "ai_answer_impression") return false;
      return parseProps(e.props_json).abstained !== true;
    });
    if (!hasAiImp) continue;

    const firstImp = ordered.find(
      (e) =>
        e.event_name === "ai_answer_impression" &&
        parseProps(e.props_json).abstained !== true,
    )!;
    const impMs = Date.parse(firstImp.occurred_at);
    const impQuery = firstImp.query_hash ?? firstImp.query ?? "";
    const impDay = firstImp.occurred_at.slice(0, 10);

    let positiveSignal = false;
    let negativeSignal = false;
    let reformulated = false;

    for (const ev of ordered) {
      const evMs = Date.parse(ev.occurred_at);
      if (evMs < impMs) continue;
      const props = parseProps(ev.props_json);

      if (ev.event_name === "ai_answer_citation_click" || ev.event_name === "ai_answer_copy") {
        positiveSignal = true;
      } else if (ev.event_name === "conversion") {
        positiveSignal = true;
      } else if (ev.event_name === "ai_answer_impression") {
        if ((ev.dwell_ms ?? 0) >= 5000) positiveSignal = true;
      } else if (ev.event_name === "ai_answer_feedback") {
        const rating = props.rating ?? ev.value;
        if (rating === "up" || rating === "positive" || rating === 1) {
          positiveSignal = true;
        } else if (rating === "down" || rating === "negative" || rating === -1 || rating === 0) {
          negativeSignal = true;
        }
      } else if (ev.event_name === "search") {
        const nextQuery = ev.query_hash ?? ev.query ?? "";
        const deltaMs = evMs - impMs;
        if (
          ev !== firstImp &&
          deltaMs > 0 &&
          deltaMs <= 30_000 &&
          nextQuery &&
          nextQuery !== impQuery
        ) {
          reformulated = true;
          negativeSignal = true;
        }
      }
      if (props.escalated_to_support === true) {
        negativeSignal = true;
      }
    }

    const solved = positiveSignal && !negativeSignal;
    const unsolved = negativeSignal || (!positiveSignal && reformulated);
    sessions.set(key, { solved, unsolved, reformulated });
    const d = dailyCounts.get(impDay) ?? { solved: 0, unsolved: 0 };
    if (solved) d.solved += 1;
    if (unsolved) d.unsolved += 1;
    dailyCounts.set(impDay, d);
  }

  return { sessions, dailyCounts };
}

export async function getAiAnswerResolutionMetrics(
  runtime: TelemetryRuntime,
  input: AiAnswerResolutionInput,
): Promise<AiAnswerResolutionMetrics> {
  const now = runtime.now ? runtime.now() : new Date();
  const win = resolveWindow(input, now);

  const params: unknown[] = [input.tenantId, input.projectId, win.from, win.to];
  let expClause = "";
  if (input.experimentId) {
    expClause = " AND experiment_id = ?";
    params.push(input.experimentId);
  }

  const events = await runtime.db.all<RawEventRow>(
    `SELECT event_name, occurred_at, unit_id, session_id, query, query_hash,
            dwell_ms, latency_ms, value, variant_key, props_json
     FROM tel_events
     WHERE tenant_id = ? AND project_id = ?
       AND occurred_at >= ? AND occurred_at < ?${expClause}
       AND event_name IN (
         'search', 'click', 'conversion',
         'ai_answer_impression', 'ai_answer_expand', 'ai_answer_copy',
         'ai_answer_citation_click', 'ai_answer_feedback', 'ai_answer_followup'
       )
     ORDER BY occurred_at ASC`,
    params,
  );

  let totalSearches = 0;
  let serpClicks = 0;
  let conversions = 0;
  let aiImpressions = 0;
  let aiAbstained = 0;
  let expands = 0;
  let copies = 0;
  let citationClicks = 0;
  let thumbsUp = 0;
  let thumbsDown = 0;
  const feedbackReasons: Record<string, number> = {};
  const ttfts: number[] = [];
  const costs: number[] = [];

  const dailyMap = new Map<
    string,
    { searches: number; ai_impressions: number; citation_clicks: number; thumbs_up: number; thumbs_down: number }
  >();
  const variantEvents = new Map<string, RawEventRow[]>();

  for (const ev of events) {
    const day = ev.occurred_at.slice(0, 10);
    const d = dailyMap.get(day) ?? {
      searches: 0,
      ai_impressions: 0,
      citation_clicks: 0,
      thumbs_up: 0,
      thumbs_down: 0,
    };
    const props = parseProps(ev.props_json);

    if (ev.variant_key) {
      const vl = variantEvents.get(ev.variant_key);
      if (vl) vl.push(ev);
      else variantEvents.set(ev.variant_key, [ev]);
    }

    switch (ev.event_name) {
      case "search":
        totalSearches += 1;
        d.searches += 1;
        break;
      case "click":
        serpClicks += 1;
        break;
      case "conversion":
        conversions += 1;
        break;
      case "ai_answer_impression":
        if (props.abstained === true) {
          aiAbstained += 1;
        } else {
          aiImpressions += 1;
          d.ai_impressions += 1;
        }
        if (typeof ev.latency_ms === "number" && Number.isFinite(ev.latency_ms)) {
          ttfts.push(ev.latency_ms);
        } else if (typeof props.ttft_ms === "number" && Number.isFinite(props.ttft_ms)) {
          ttfts.push(props.ttft_ms);
        }
        if (typeof props.cost_usd === "number" && Number.isFinite(props.cost_usd)) {
          costs.push(props.cost_usd);
        }
        break;
      case "ai_answer_expand":
        expands += 1;
        break;
      case "ai_answer_copy":
        copies += 1;
        break;
      case "ai_answer_citation_click":
        citationClicks += 1;
        d.citation_clicks += 1;
        break;
      case "ai_answer_feedback": {
        const rating = props.rating ?? ev.value;
        if (rating === "up" || rating === "positive" || rating === 1) {
          thumbsUp += 1;
          d.thumbs_up += 1;
        } else if (rating === "down" || rating === "negative" || rating === -1 || rating === 0) {
          thumbsDown += 1;
          d.thumbs_down += 1;
        }
        if (typeof props.reason === "string" && props.reason.trim()) {
          const reason = props.reason.trim();
          feedbackReasons[reason] = (feedbackReasons[reason] ?? 0) + 1;
        }
        break;
      }
      default:
        break;
    }
    dailyMap.set(day, d);
  }

  const known =
    totalSearches > 0 || aiImpressions > 0 || aiAbstained > 0 || thumbsUp > 0 || thumbsDown > 0;
  const { sessions, dailyCounts } = evaluateSessions(events);
  let solvedSessions = 0;
  let unsolvedSessions = 0;
  let reformulatedSessions = 0;
  for (const s of sessions.values()) {
    if (s.solved) solvedSessions += 1;
    if (s.unsolved) unsolvedSessions += 1;
    if (s.reformulated) reformulatedSessions += 1;
  }

  const dailySeries: AiAnswerDailyMetricPoint[] = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, d]) => {
      const sc = dailyCounts.get(day) ?? { solved: 0, unsolved: 0 };
      const evalCount = sc.solved + sc.unsolved;
      return {
        day,
        ...d,
        solved_sessions: sc.solved,
        unsolved_sessions: sc.unsolved,
        session_resolution_rate: safeRate(sc.solved, evalCount),
      };
    });

  let byVariant: AiAnswerResolutionMetrics["by_variant"];
  if (input.experimentId && variantEvents.size > 0) {
    byVariant = {};
    for (const [vKey, vList] of variantEvents.entries()) {
      let vs = 0;
      let vc = 0;
      let vconv = 0;
      let vgmv = 0;
      let vai = 0;
      let vcit = 0;
      let vup = 0;
      let vdown = 0;
      const vTtfts: number[] = [];
      const vCosts: number[] = [];
      for (const ev of vList) {
        const props = parseProps(ev.props_json);
        if (ev.event_name === "search") vs += 1;
        else if (ev.event_name === "click") vc += 1;
        else if (ev.event_name === "conversion") {
          vconv += 1;
          if (typeof ev.value === "number" && Number.isFinite(ev.value)) vgmv += ev.value;
        } else if (ev.event_name === "ai_answer_impression" && props.abstained !== true) {
          vai += 1;
          if (typeof props.ttft_ms === "number") vTtfts.push(props.ttft_ms);
          else if (typeof ev.latency_ms === "number") vTtfts.push(ev.latency_ms);
          if (typeof props.cost_usd === "number") vCosts.push(props.cost_usd);
        } else if (ev.event_name === "ai_answer_citation_click") vcit += 1;
        else if (ev.event_name === "ai_answer_feedback") {
          const rating = props.rating ?? ev.value;
          if (rating === "up" || rating === "positive" || rating === 1) vup += 1;
          else if (rating === "down" || rating === "negative" || rating === -1 || rating === 0) {
            vdown += 1;
          }
        }
      }
      const vsess = evaluateSessions(vList).sessions;
      let vSolved = 0;
      let vRef = 0;
      for (const st of vsess.values()) {
        if (st.solved) vSolved += 1;
        if (st.reformulated) vRef += 1;
      }
      byVariant[vKey] = {
        searches: vs,
        ai_impressions: vai,
        trigger_rate: safeRate(vai, vs),
        citation_clicks: vcit,
        thumbs_up: vup,
        thumbs_down: vdown,
        session_resolution_rate: safeRate(vSolved, vsess.size),
        query_reformulation_rate: safeRate(vRef, vsess.size),
        serp_ctr: safeRate(vc, vs),
        overall_cvr: safeRate(vconv, vs),
        gmv: Math.round(vgmv * 100) / 100,
        avg_ttft_ms:
          vTtfts.length > 0
            ? Math.round((vTtfts.reduce((a, b) => a + b, 0) / vTtfts.length) * 10) / 10
            : null,
        avg_cost_usd:
          vCosts.length > 0
            ? Math.round((vCosts.reduce((a, b) => a + b, 0) / vCosts.length) * 1_000_000) /
              1_000_000
            : null,
      };
    }
  }

  return {
    known,
    window: win,
    total_searches: totalSearches,
    ai_impressions: aiImpressions,
    ai_abstained: aiAbstained,
    trigger_rate: known ? safeRate(aiImpressions, totalSearches) : null,
    expands,
    copies,
    citation_clicks: citationClicks,
    citation_ctr: safeRate(citationClicks, aiImpressions),
    thumbs_up: thumbsUp,
    thumbs_down: thumbsDown,
    explicit_positive_rate: safeRate(thumbsUp, thumbsUp + thumbsDown),
    feedback_reasons: feedbackReasons,
    sessions_evaluated: sessions.size,
    solved_sessions: solvedSessions,
    unsolved_sessions: unsolvedSessions,
    reformulated_sessions: reformulatedSessions,
    session_resolution_rate: safeRate(solvedSessions, sessions.size),
    query_reformulation_rate: safeRate(reformulatedSessions, sessions.size),
    avg_ttft_ms:
      ttfts.length > 0
        ? Math.round((ttfts.reduce((a, b) => a + b, 0) / ttfts.length) * 10) / 10
        : null,
    p95_ttft_ms: percentile(ttfts, 95),
    avg_cost_usd:
      costs.length > 0
        ? Math.round((costs.reduce((a, b) => a + b, 0) / costs.length) * 1_000_000) / 1_000_000
        : null,
    serp_ctr: known ? safeRate(serpClicks, totalSearches) : null,
    overall_cvr: known ? safeRate(conversions, totalSearches) : null,
    daily_series: dailySeries,
    ...(byVariant ? { by_variant: byVariant } : {}),
  };
}
