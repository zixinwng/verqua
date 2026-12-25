"""Example custom ranker wrapping a PyTorch / Cross-Encoder / BGE-Reranker model.

Set environment variable:
    CUSTOM_RANKER_CLASS=examples.custom_pytorch_ranker:ExampleCrossEncoderRanker
"""

from __future__ import annotations

from typing import Any

from sdk.verqua_ranker_sdk import BaseRanker


class ExampleCrossEncoderRanker(BaseRanker):
    runtime_name = "custom-cross-encoder"

    def __init__(self) -> None:
        self.model_version = "example-ce-v1"

    def score(
        self,
        query: str,
        candidates: list[dict[str, Any]],
        user_context: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        q_tokens = set(query.lower().split())
        scored: list[dict[str, Any]] = []
        for cand in candidates:
            title = str(cand.get("title") or "").lower()
            base_score = float(cand.get("base_score", cand.get("score", 0.0)))
            overlap = (
                len(q_tokens.intersection(title.split())) / len(q_tokens)
                if q_tokens
                else 0.0
            )
            attrs = cand.get("attributes") or {}
            ctr_7d = float(attrs.get("ctr_7d", 0.05))
            final_score = round(0.45 * overlap + 0.35 * ctr_7d + 0.2 * (base_score / 20.0), 6)
            scored.append(
                {
                    "item_id": str(cand["item_id"]),
                    "score": final_score,
                    "sub_scores": {
                        "semantic_overlap": round(overlap, 4),
                        "ctr_prior": round(ctr_7d, 4),
                    },
                }
            )
        scored.sort(key=lambda entry: entry["score"], reverse=True)
        return scored
