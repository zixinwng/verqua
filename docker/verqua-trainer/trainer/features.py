"""Automatic feature engineering for Verqua Auto-LTR training."""

from __future__ import annotations

import json
import math
from typing import Any

import numpy as np

FEATURE_LABELS_ZH: dict[str, str] = {
    "base_score": "基础召回分",
    "norm_base_score": "归一化召回分",
    "query_title_overlap": "词项覆盖率",
    "exact_title_match": "标题精确匹配",
    "ctr_7d": "近7天点击率",
    "cvr_7d": "近7天转化率",
    "sales_30d_log": "近30天销量(对数)",
    "price": "商品价格",
    "price_to_cat_avg": "类目价格比",
    "rating": "商品评分",
    "in_stock": "库存状态",
    "rank_prior": "曝光位次先验",
}

DEFAULT_FEATURE_ORDER: list[str] = [
    "base_score",
    "norm_base_score",
    "query_title_overlap",
    "exact_title_match",
    "ctr_7d",
    "cvr_7d",
    "sales_30d_log",
    "price",
    "price_to_cat_avg",
    "rating",
    "in_stock",
    "rank_prior",
]


def _parse_features(row: dict[str, Any]) -> dict[str, Any]:
    raw = row.get("features")
    if isinstance(raw, dict):
        return raw
    raw_json = row.get("features_json")
    if isinstance(raw_json, str) and raw_json:
        try:
            parsed = json.loads(raw_json)
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    return {}


def build_feature_matrix(
    rows: list[dict[str, Any]],
) -> tuple[np.ndarray, list[str], np.ndarray, np.ndarray, np.ndarray]:
    """Return (X, feature_names, y, weights, query_groups)."""
    cat_prices: dict[str, list[float]] = {}
    q_scores: dict[str, list[float]] = {}
    parsed_list: list[dict[str, Any]] = []

    for row in rows:
        feats = _parse_features(row)
        parsed_list.append(feats)
        cat = str(feats.get("category") or "__all__")
        price = float(feats.get("price") or 0.0)
        if price > 0:
            cat_prices.setdefault(cat, []).append(price)
        qh = str(row.get("query_hash") or row.get("query") or "")
        q_scores.setdefault(qh, []).append(float(feats.get("base_score") or 0.0))

    cat_avg = {k: (sum(v) / len(v)) for k, v in cat_prices.items() if v}
    q_max = {k: max(max(v), 1e-6) for k, v in q_scores.items() if v}

    X_rows: list[list[float]] = []
    y_rows: list[float] = []
    w_rows: list[float] = []
    groups: list[str] = []

    for row, feats in zip(rows, parsed_list):
        query = str(row.get("query") or "").lower().strip()
        title = str(feats.get("title") or "").lower().strip()
        q_tokens = set(query.split())
        t_tokens = set(title.split())
        overlap = len(q_tokens.intersection(t_tokens)) / len(q_tokens) if q_tokens else 0.0
        exact_match = 1.0 if (query and query in title) else 0.0

        base_score = float(feats.get("base_score") or 0.0)
        qh = str(row.get("query_hash") or query or "unknown")
        norm_base = base_score / q_max.get(qh, 1.0)

        price = float(feats.get("price") or 0.0)
        cat = str(feats.get("category") or "__all__")
        avg_price = cat_avg.get(cat, max(price, 1.0))
        price_ratio = price / max(avg_price, 1.0)

        sales_30d = float(feats.get("sales_30d") or 0.0)
        ctr_7d = float(feats.get("ctr_7d") or 0.0)
        cvr_7d = float(feats.get("cvr_7d") or 0.0)
        rating = float(feats.get("rating") or 0.0)
        in_stock = 1.0 if feats.get("in_stock", True) else 0.0
        rank = int(row.get("rank") or 0)
        rank_prior = 1.0 / math.log2(rank + 2) if rank > 0 else 0.0

        X_rows.append(
            [
                base_score,
                norm_base,
                overlap,
                exact_match,
                ctr_7d,
                cvr_7d,
                math.log1p(max(0.0, sales_30d)),
                price,
                price_ratio,
                rating,
                in_stock,
                rank_prior,
            ]
        )
        y_rows.append(float(row.get("label") or 0.0))
        w_rows.append(float(row.get("position_weight") or 1.0))
        groups.append(qh)

    return (
        np.asarray(X_rows, dtype=np.float32),
        list(DEFAULT_FEATURE_ORDER),
        np.asarray(y_rows, dtype=np.float32),
        np.asarray(w_rows, dtype=np.float32),
        np.asarray(groups),
    )
