"""Verqua Ranker — stateless HTTP scoring container implementing Verqua Scoring Protocol v1.

Supports:
- ONNX Runtime (CPU or GPU via ONNX_EXECUTION_PROVIDERS)
- LightGBM native Booster
- Custom Python rankers implementing `sdk.verqua_ranker_sdk.BaseRanker`
- Automatic manifest polling, SHA-256 verification, and atomic hot reload
"""

from __future__ import annotations

import asyncio
import hashlib
import importlib
import os
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from typing import Any

import httpx
import numpy as np
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from sdk.verqua_ranker_sdk import BaseRanker

VERQUA_API_URL = os.getenv("VERQUA_API_URL", "").rstrip("/")
VERQUA_TOKEN = os.getenv("VERQUA_TOKEN", "")
VERQUA_ENDPOINT_SLUG = os.getenv("VERQUA_ENDPOINT_SLUG", "")
VERQUA_POLL_SECONDS = max(5, int(os.getenv("VERQUA_POLL_SECONDS", "30")))
CUSTOM_RANKER_CLASS = os.getenv("CUSTOM_RANKER_CLASS", "")
ONNX_PROVIDERS = [
    p.strip()
    for p in os.getenv("ONNX_EXECUTION_PROVIDERS", "CPUExecutionProvider").split(",")
    if p.strip()
]


class ScoreCandidate(BaseModel):
    item_id: str
    title: str = ""
    score: float = 0.0
    base_score: float | None = None
    source_order: int = 0
    category: str | None = None
    brand: str | None = None
    shop_id: str | None = None
    price: float | None = None
    origin: str = "organic"
    attributes: dict[str, Any] = Field(default_factory=dict)


class ScoreRequest(BaseModel):
    protocol_version: str = "1.0"
    trace_id: str | None = None
    project_id: str | None = None
    stage_kind: str = "rank"
    model_version: str | None = None
    query: str
    top_n: int | None = None
    params: dict[str, Any] = Field(default_factory=dict)
    user_context: dict[str, Any] | None = None
    candidates: list[ScoreCandidate]


class LoadedModel:
    def __init__(
        self,
        runtime: str,
        version: str,
        feature_schema: list[str],
        onnx_session: Any = None,
        lgb_booster: Any = None,
        custom_ranker: BaseRanker | None = None,
    ) -> None:
        self.runtime = runtime
        self.version = version
        self.feature_schema = feature_schema
        self.onnx_session = onnx_session
        self.lgb_booster = lgb_booster
        self.custom_ranker = custom_ranker

    def build_matrix(self, query: str, candidates: list[ScoreCandidate]) -> np.ndarray:
        q_tokens = set(query.lower().split())
        rows: list[list[float]] = []
        for c in candidates:
            base = float(c.base_score if c.base_score is not None else c.score)
            title_tokens = set((c.title or "").lower().split())
            overlap = len(q_tokens.intersection(title_tokens)) / len(q_tokens) if q_tokens else 0.0
            attrs = c.attributes or {}
            feature_map = {
                "base_score": base,
                "source_order": float(c.source_order),
                "price": float(c.price or 0.0),
                "title_overlap": overlap,
                "sales_30d": float(attrs.get("sales_30d", 0.0) or 0.0),
                "ctr_7d": float(attrs.get("ctr_7d", 0.0) or 0.0),
                "cvr_7d": float(attrs.get("cvr_7d", 0.0) or 0.0),
                "rating": float(attrs.get("rating", 0.0) or 0.0),
                "in_stock": 1.0 if attrs.get("in_stock", True) else 0.0,
            }
            if self.feature_schema:
                vec = [float(feature_map.get(name, attrs.get(name, 0.0)) or 0.0) for name in self.feature_schema]
            else:
                vec = list(feature_map.values())
            rows.append(vec)
        return np.asarray(rows, dtype=np.float32)


class RankerState:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.active: LoadedModel | None = None
        self.last_sha256: str | None = None
        if CUSTOM_RANKER_CLASS:
            self.active = self._load_custom_class(CUSTOM_RANKER_CLASS)

    def _load_custom_class(self, dotted: str) -> LoadedModel:
        mod_name, cls_name = dotted.split(":", 1)
        module = importlib.import_module(mod_name)
        cls = getattr(module, cls_name)
        instance: BaseRanker = cls()
        instance.load()
        return LoadedModel(
            runtime=getattr(instance, "runtime_name", "custom"),
            version=str(getattr(instance, "model_version", "custom-v1")),
            feature_schema=[],
            custom_ranker=instance,
        )

    def swap(self, model: LoadedModel, sha256: str | None = None) -> None:
        with self._lock:
            self.active = model
            self.last_sha256 = sha256

    def current(self) -> LoadedModel | None:
        with self._lock:
            return self.active


state = RankerState()


async def reload_from_control_plane() -> dict[str, Any]:
    if not VERQUA_API_URL or not VERQUA_ENDPOINT_SLUG:
        return {"reloaded": False, "reason": "control_plane_not_configured"}

    headers = {"accept": "application/json"}
    if VERQUA_TOKEN:
        headers["authorization"] = f"Bearer {VERQUA_TOKEN}"

    manifest_url = f"{VERQUA_API_URL}/v1/platform/ranking/endpoints/by-slug/{VERQUA_ENDPOINT_SLUG}/manifest"
    async with httpx.AsyncClient(timeout=15.0) as client:
        res = await client.get(manifest_url, headers=headers)
        res.raise_for_status()
        manifest = res.json()
        version = manifest.get("version")
        download_path = manifest.get("artifact_download_path")
        if not version or not download_path:
            return {"reloaded": False, "reason": "no_bound_version"}

        sha256 = version.get("artifact_sha256")
        if sha256 and sha256 == state.last_sha256:
            return {"reloaded": False, "reason": "already_up_to_date", "version": version.get("version")}

        artifact_res = await client.get(f"{VERQUA_API_URL}{download_path}", headers=headers)
        artifact_res.raise_for_status()
        raw_bytes = artifact_res.content
        computed_sha = hashlib.sha256(raw_bytes).hexdigest()
        if sha256 and computed_sha != sha256:
            raise ValueError(f"artifact SHA-256 mismatch: expected {sha256}, got {computed_sha}")

        fmt = version.get("artifact_format", "onnx")
        feature_schema = [
            f["name"] if isinstance(f, dict) and "name" in f else str(f)
            for f in (version.get("feature_schema") or [])
        ]
        suffix = ".onnx" if fmt == "onnx" else ".txt"
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(raw_bytes)
            tmp_path = tmp.name

        try:
            if fmt == "onnx":
                import onnxruntime as ort  # type: ignore[import-not-found]

                session = ort.InferenceSession(tmp_path, providers=ONNX_PROVIDERS)
                model = LoadedModel(
                    runtime="onnx",
                    version=str(version.get("version", "v1")),
                    feature_schema=feature_schema,
                    onnx_session=session,
                )
            elif fmt == "lightgbm_txt":
                import lightgbm as lgb  # type: ignore[import-not-found]

                booster = lgb.Booster(model_file=tmp_path)
                model = LoadedModel(
                    runtime="lightgbm",
                    version=str(version.get("version", "v1")),
                    feature_schema=feature_schema,
                    lgb_booster=booster,
                )
            else:
                return {"reloaded": False, "reason": f"unsupported_format:{fmt}"}
            state.swap(model, sha256=computed_sha)
            return {"reloaded": True, "version": model.version, "runtime": model.runtime}
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


async def _poll_loop() -> None:
    while True:
        try:
            await reload_from_control_plane()
        except Exception:
            pass
        await asyncio.sleep(VERQUA_POLL_SECONDS)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    task = None
    if VERQUA_API_URL and VERQUA_ENDPOINT_SLUG:
        task = asyncio.create_task(_poll_loop())
    try:
        yield
    finally:
        if task:
            task.cancel()


app = FastAPI(title="Verqua Ranker", version="1.0.0", lifespan=lifespan)


@app.get("/healthz")
async def healthz() -> dict[str, Any]:
    active = state.current()
    return {
        "ok": True,
        "runtime": active.runtime if active else "fallback_baseline",
        "endpoint_slug": VERQUA_ENDPOINT_SLUG or None,
        "loaded_models": [active.version] if active else [],
    }


@app.post("/internal/reload")
async def trigger_reload() -> dict[str, Any]:
    try:
        return await reload_from_control_plane()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/v1/score")
async def score(request: ScoreRequest) -> dict[str, Any]:
    started = time.perf_counter()
    active = state.current()
    candidates = request.candidates

    if not candidates:
        return {
            "model_version": active.version if active else "baseline-fallback",
            "took_ms": 0.0,
            "order": [],
        }

    order: list[dict[str, Any]]
    if active and active.custom_ranker is not None:
        raw_dicts = [c.model_dump() for c in candidates]
        order = active.custom_ranker.score(
            query=request.query,
            candidates=raw_dicts,
            user_context=request.user_context,
            params=request.params,
        )
    elif active and active.onnx_session is not None:
        matrix = active.build_matrix(request.query, candidates)
        input_name = active.onnx_session.get_inputs()[0].name
        outputs = active.onnx_session.run(None, {input_name: matrix})
        preds = np.asarray(outputs[0]).reshape(-1)
        order = [
            {"item_id": c.item_id, "score": float(preds[i])}
            for i, c in enumerate(candidates)
        ]
        order.sort(key=lambda e: e["score"], reverse=True)
    elif active and active.lgb_booster is not None:
        matrix = active.build_matrix(request.query, candidates)
        preds = active.lgb_booster.predict(matrix)
        order = [
            {"item_id": c.item_id, "score": float(preds[i])}
            for i, c in enumerate(candidates)
        ]
        order.sort(key=lambda e: e["score"], reverse=True)
    else:
        # Safe deterministic baseline ordering when no artifact is loaded yet.
        order = [
            {
                "item_id": c.item_id,
                "score": float(c.base_score if c.base_score is not None else c.score),
            }
            for c in candidates
        ]
        order.sort(key=lambda e: e["score"], reverse=True)

    if request.top_n is not None and request.top_n > 0:
        order = order[: request.top_n]

    took_ms = round((time.perf_counter() - started) * 1000.0, 3)
    return {
        "model_version": active.version if active else "baseline-fallback",
        "took_ms": took_ms,
        "order": order,
    }
