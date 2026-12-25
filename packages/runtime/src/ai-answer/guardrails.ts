/**
 * Output Guardrails for Search AI Answer (AA-02).
 * Refusal/abstention detection, citation validity checking, and blocked output term filtering.
 */

import {
  DEFAULT_AI_ANSWER_GUARDRAILS,
  type AiAnswerCitation,
  type AiAnswerGuardrailsConfig,
} from "./types.js";

export interface GuardrailEvaluation {
  abstained: boolean;
  abstainReason: string | null;
  sanitizedText: string;
  invalidCitations: number[];
}

const ABSTAIN_MARKERS = [
  "[abstain]",
  "无法根据当前证据回答",
  "证据不足以回答",
  "insufficient evidence to answer",
];

export function applyOutputGuardrails(input: {
  text: string;
  citations: AiAnswerCitation[];
  guardrails?: AiAnswerGuardrailsConfig;
  evidenceCount: number;
}): GuardrailEvaluation {
  const cfg = {
    ...DEFAULT_AI_ANSWER_GUARDRAILS,
    ...(input.guardrails ?? {}),
  };

  if (cfg.abstain_on_insufficient_evidence && input.evidenceCount === 0) {
    return {
      abstained: true,
      abstainReason: "insufficient_evidence",
      sanitizedText: "",
      invalidCitations: [],
    };
  }

  const trimmed = input.text.trim();
  if (!trimmed) {
    return {
      abstained: true,
      abstainReason: "empty_output",
      sanitizedText: "",
      invalidCitations: [],
    };
  }

  const lower = trimmed.toLowerCase();
  if (ABSTAIN_MARKERS.some((marker) => lower.includes(marker))) {
    return {
      abstained: true,
      abstainReason: "model_abstained",
      sanitizedText: "",
      invalidCitations: [],
    };
  }

  for (const term of cfg.blocked_output_terms) {
    const t = term.trim();
    if (t && lower.includes(t.toLowerCase())) {
      return {
        abstained: true,
        abstainReason: `blocked_output_term:${t}`,
        sanitizedText: "",
        invalidCitations: [],
      };
    }
  }

  let sanitizedText = trimmed;
  const invalidCitations: number[] = [];
  if (cfg.verify_citations) {
    const maxIndex = input.citations.length;
    const seen = new Set<number>();
    sanitizedText = sanitizedText.replace(/\[(\d+)\]/gu, (full, rawNum: string) => {
      const idx = Number(rawNum);
      if (!Number.isInteger(idx) || idx < 1 || idx > maxIndex) {
        if (!seen.has(idx)) {
          seen.add(idx);
          invalidCitations.push(idx);
        }
        return "";
      }
      return full;
    });
  }

  return {
    abstained: false,
    abstainReason: null,
    sanitizedText: sanitizedText.replace(/[ \t]{2,}/gu, " ").trim(),
    invalidCitations,
  };
}
