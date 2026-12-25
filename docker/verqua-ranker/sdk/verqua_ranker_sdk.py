"""Verqua Ranker SDK — minimal interface for custom scoring models.

Implement `BaseRanker` to host any PyTorch, TensorFlow, HuggingFace
Cross-Encoder, BGE-Reranker, or custom business model behind Verqua Scoring
Protocol v1 without modifying gateway code.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any


class BaseRanker(ABC):
    """Base contract for pluggable Verqua ranking/reranking models."""

    runtime_name: str = "custom"

    def load(
        self,
        artifact_path: str | None = None,
        feature_schema: list[Any] | None = None,
    ) -> None:
        """Optional lifecycle hook called during startup or hot reload."""

    @abstractmethod
    def score(
        self,
        query: str,
        candidates: list[dict[str, Any]],
        user_context: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        """Score candidates and return ordered entries.

        Each returned dict must contain:
            - `item_id`: str
            - `score`: float (finite)
            - `sub_scores`: optional dict[str, float]
        """
