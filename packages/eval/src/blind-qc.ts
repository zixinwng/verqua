import { randomId, type PlatformDatabase } from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import { EvalError } from "./errors.js";
import {
  getRoundRow,
  listRoundJudgments,
  submitJudgment,
  type EvalItemRow,
  type EvalJudgment,
  type EvalQueryRow,
} from "./rounds.js";

export type BlindVoteValue = "A" | "B" | "tie";

export interface BlindPairSide {
  items: Array<{
    item_id: string;
    title: string;
    category: string | null;
    image_url: string | null;
    price: string | null;
    rank: number;
  }>;
}

export interface BlindPair {
  pair_id: string;
  query_id: string;
  query: string;
  side_a: BlindPairSide;
  side_b: BlindPairSide;
}

interface StoredBlindVote {
  id: string;
  pair_id: string;
  query_id: string;
  vote: BlindVoteValue;
  preferred: "baseline" | "candidate" | "tie";
  voter_id: string | null;
  created_at: string;
}

function parseConfig(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function readBlindVotes(config: string): StoredBlindVote[] {
  const parsed = parseConfig(config).blind_votes;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (entry): entry is StoredBlindVote =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof (entry as { id?: unknown }).id === "string" &&
      typeof (entry as { vote?: unknown }).vote === "string",
  );
}

function sideMapping(queryHash: string): boolean {
  const digest = sha256Hex(queryHash);
  return Number.parseInt(digest.slice(0, 2), 16) % 2 === 0;
}

function serializeSide(items: EvalItemRow[]): BlindPairSide {
  return {
    items: items
      .slice()
      .sort((left, right) => left.rank - right.rank)
      .map((item) => ({
        item_id: item.item_id,
        title: item.title,
        category: item.category,
        image_url: item.image_url,
        price: item.price,
        rank: Number(item.rank),
      })),
  };
}

function pairIdFor(roundId: string, queryId: string): string {
  return `bp_${sha256Hex(`${roundId}:${queryId}`).slice(0, 16)}`;
}

export async function buildBlindPairs(
  db: PlatformDatabase,
  tenantId: string,
  roundId: string,
  baselineRoundId: string,
): Promise<{
  round_id: string;
  baseline_round_id: string;
  pairs: BlindPair[];
  items: BlindPair[];
  votes: Array<Omit<StoredBlindVote, "preferred">>;
}> {
  const round = await getRoundRow(db, tenantId, roundId);
  if (!round) throw new EvalError(404, "not_found");
  const baseline = await getRoundRow(db, tenantId, baselineRoundId);
  if (!baseline) throw new EvalError(404, "baseline_not_found");
  if (round.project_id !== baseline.project_id) {
    throw new EvalError(
      400,
      "cross_project_operation_forbidden",
      "baseline round belongs to another project",
    );
  }

  const loadQueries = async (targetRoundId: string) => {
    const rows = await db.all<EvalQueryRow>(
      `SELECT q.id, q.tenant_id, q.project_id, q.text, q.query_hash, q.category, q.daily_pv, q.created_at
       FROM eval_queries q
       INNER JOIN eval_items i ON i.query_id = q.id AND i.round_id = ?
       WHERE q.tenant_id = ?
       GROUP BY q.id
       ORDER BY q.created_at ASC, q.id ASC`,
      [targetRoundId, tenantId],
    );
    const items = await db.all<EvalItemRow>(
      `SELECT id, tenant_id, round_id, query_id, item_id, title, category, image_url, price, attrs, rank, fingerprint, created_at
       FROM eval_items WHERE round_id = ? ORDER BY query_id ASC, rank ASC, id ASC`,
      [targetRoundId],
    );
    const byQuery = new Map<string, EvalItemRow[]>();
    for (const item of items) {
      const list = byQuery.get(item.query_id) ?? [];
      list.push(item);
      byQuery.set(item.query_id, list);
    }
    return { rows, byQuery };
  };

  const candidateData = await loadQueries(roundId);
  const baselineData = await loadQueries(baselineRoundId);
  const baselineByHash = new Map(
    baselineData.rows.map((query) => [query.query_hash, query]),
  );

  const pairs: BlindPair[] = [];
  for (const query of candidateData.rows) {
    const baselineQuery = baselineByHash.get(query.query_hash);
    if (!baselineQuery) continue;
    const baselineItems = baselineData.byQuery.get(baselineQuery.id) ?? [];
    const candidateItems = candidateData.byQuery.get(query.id) ?? [];
    const baselineEven = sideMapping(query.query_hash);
    const sideAItems = baselineEven ? baselineItems : candidateItems;
    const sideBItems = baselineEven ? candidateItems : baselineItems;
    pairs.push({
      pair_id: pairIdFor(roundId, query.id),
      query_id: query.id,
      query: query.text,
      side_a: serializeSide(sideAItems),
      side_b: serializeSide(sideBItems),
    });
  }

  const config = parseConfig(round.config);
  config.blind_pairs = pairs.map((pair) => ({
    pair_id: pair.pair_id,
    query_id: pair.query_id,
    query_hash:
      candidateData.rows.find((row) => row.id === pair.query_id)?.query_hash ?? "",
  }));
  await db.run(
    "UPDATE eval_rounds SET config = ? WHERE id = ? AND tenant_id = ?",
    [JSON.stringify(config), roundId, tenantId],
  );
  const votes = readBlindVotes(round.config).map(({ preferred: _preferred, ...rest }) => rest);
  return {
    round_id: roundId,
    baseline_round_id: baselineRoundId,
    pairs,
    items: pairs,
    votes,
  };
}

export async function recordBlindVote(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    roundId: string;
    queryId?: string;
    pairId?: string;
    vote: string;
    voterId?: string | null;
    now?: Date;
  },
): Promise<{ recorded: true; vote: Omit<StoredBlindVote, "preferred"> }> {
  const round = await getRoundRow(db, input.tenantId, input.roundId);
  if (!round) throw new EvalError(404, "not_found");
  const normalizedVote =
    input.vote === "A" || input.vote === "a"
      ? "A"
      : input.vote === "B" || input.vote === "b"
        ? "B"
        : input.vote === "tie" || input.vote === "TIE"
          ? "tie"
          : null;
  if (!normalizedVote) {
    throw new EvalError(400, "invalid_request", "vote must be A, B, or tie");
  }
  let queryId = input.queryId ?? null;
  const parsedConfig = parseConfig(round.config);
  if (!queryId && input.pairId) {
    const mapped = Array.isArray(parsedConfig.blind_pairs)
      ? (parsedConfig.blind_pairs as Array<{ pair_id?: unknown; query_id?: unknown }>).find(
          (pair) => pair.pair_id === input.pairId && typeof pair.query_id === "string",
        )
      : undefined;
    if (mapped && typeof mapped.query_id === "string") queryId = mapped.query_id;
  }
  if (!queryId) {
    throw new EvalError(400, "invalid_request", "query_id or pair_id is required");
  }
  const query = await db.get<{ id: string; query_hash: string }>(
    "SELECT id, query_hash FROM eval_queries WHERE id = ? AND tenant_id = ?",
    [queryId, input.tenantId],
  );
  if (!query) throw new EvalError(404, "query_not_found");
  const pairId = input.pairId ?? pairIdFor(input.roundId, query.id);
  const baselineIsA = sideMapping(query.query_hash);
  const preferred: StoredBlindVote["preferred"] =
    normalizedVote === "tie"
      ? "tie"
      : normalizedVote === "A"
        ? baselineIsA
          ? "baseline"
          : "candidate"
        : baselineIsA
          ? "candidate"
          : "baseline";
  const stored: StoredBlindVote = {
    id: randomId("bvt"),
    pair_id: pairId,
    query_id: query.id,
    vote: normalizedVote,
    preferred,
    voter_id: input.voterId ?? null,
    created_at: (input.now ?? new Date()).toISOString(),
  };
  const config = parseConfig(round.config);
  const votes = readBlindVotes(round.config);
  votes.push(stored);
  config.blind_votes = votes;
  await db.run(
    "UPDATE eval_rounds SET config = ? WHERE id = ? AND tenant_id = ?",
    [JSON.stringify(config), round.id, input.tenantId],
  );
  const { preferred: _preferred, ...publicVote } = stored;
  return { recorded: true, vote: publicVote };
}

import { getProjectQcHealth } from "./exam.js";
import { findProjectDisagreements } from "./workbench.js";

export interface QcDisagreement {
  item_row_id: string;
  query_id: string;
  query_text?: string;
  item_title?: string;
  disagreement_type?: "human_human" | "human_llm" | "llm_llm" | "resample_overturn";
  human_grade: number;
  qc_grade: number;
  human_reason: string | null;
  qc_reason: string | null;
  human_annotator_id: string | null;
  qc_annotator_id: string | null;
}

export interface QcSummary {
  round_id: string;
  total_qc_items: number;
  agreed_count: number;
  agreement_rate: number;
  disagreements: QcDisagreement[];
  all_disagreements?: QcDisagreement[];
  golden_stats?: { served: number; correct: number; accuracy: number | null };
  suspended_raters?: Array<{ user_id: string; suspend_reason: string | null; suspended_at: string | null }>;
}

export async function getQcSummary(
  db: PlatformDatabase,
  tenantId: string,
  roundId: string,
): Promise<QcSummary> {
  const round = await getRoundRow(db, tenantId, roundId);
  if (!round) throw new EvalError(404, "not_found");
  const judgments = await listRoundJudgments(db, tenantId, roundId);
  const itemRows = await db.all<{ id: string; title: string; query_text: string }>(
    `SELECT i.id, i.title, q.text AS query_text
     FROM eval_items i LEFT JOIN eval_queries q ON q.id = i.query_id
     WHERE i.round_id = ?`,
    [roundId],
  );
  const itemMeta = new Map(itemRows.map((r) => [r.id, r]));

  const humans = new Map<string, EvalJudgment>();
  const qcs = new Map<string, EvalJudgment>();
  for (const judgment of judgments) {
    if (judgment.source === "human") humans.set(judgment.item_row_id, judgment);
    else if (judgment.source === "resample") qcs.set(judgment.item_row_id, judgment);
  }
  let agreed = 0;
  const disagreements: QcDisagreement[] = [];
  for (const [itemRowId, qc] of qcs.entries()) {
    const human = humans.get(itemRowId);
    if (!human) continue;
    if (human.grade === qc.grade) {
      agreed += 1;
    } else {
      const meta = itemMeta.get(itemRowId);
      disagreements.push({
        item_row_id: itemRowId,
        query_id: qc.query_id,
        query_text: meta?.query_text,
        item_title: meta?.title,
        disagreement_type: "resample_overturn",
        human_grade: human.grade,
        qc_grade: qc.grade,
        human_reason: human.reason,
        qc_reason: qc.reason,
        human_annotator_id: human.annotator_id,
        qc_annotator_id: qc.annotator_id,
      });
    }
  }
  const detected = await findProjectDisagreements(db, tenantId, round.project_id, roundId);
  const all_disagreements: QcDisagreement[] = detected.map((d) => ({
    item_row_id: d.item_row_id,
    query_id: d.query_id,
    query_text: d.query_text,
    item_title: d.item.title,
    disagreement_type: d.disagreement_type,
    human_grade: d.ballotA.grade,
    qc_grade: d.ballotB.grade,
    human_reason: d.ballotA.reason,
    qc_reason: d.ballotB.reason,
    human_annotator_id: d.ballotA.annotator_id,
    qc_annotator_id: d.ballotB.annotator_id,
  }));
  const health = await getProjectQcHealth(db, tenantId, round.project_id).catch(() => null);
  const totalQc = agreed + disagreements.length;
  return {
    round_id: roundId,
    total_qc_items: totalQc,
    agreed_count: agreed,
    agreement_rate: totalQc > 0 ? agreed / totalQc : 0,
    disagreements,
    all_disagreements,
    ...(health
      ? {
          golden_stats: health.golden_stats,
          suspended_raters: health.suspended_raters.map((r) => ({
            user_id: r.user_id,
            suspend_reason: r.suspend_reason,
            suspended_at: r.suspended_at,
          })),
        }
      : {}),
  };
}

export async function arbitrateRoundItem(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    roundId: string;
    itemRowId: string;
    grade: number;
    reason?: string | null;
    symptomTags?: unknown;
    annotatorId?: string | null;
    now?: Date;
  },
) {
  return submitJudgment(db, {
    tenantId: input.tenantId,
    roundId: input.roundId,
    itemRowId: input.itemRowId,
    grade: input.grade,
    reason: input.reason ?? null,
    symptomTags: input.symptomTags,
    source: "arbitration",
    annotatorId: input.annotatorId ?? null,
    ...(input.now ? { now: input.now } : {}),
  });
}
