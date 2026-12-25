"""Verqua Auto-LTR trainer worker.

Supports two execution modes:
1. HTTP dispatch server (`POST /jobs`) called by Verqua API when VERQUA_TRAINER_URL is set.
2. Standalone polling (`python -m trainer.worker --poll`) claiming queued jobs from Verqua.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
from typing import Any

import httpx
from fastapi import BackgroundTasks, FastAPI

from trainer.pipeline import run_auto_ltr_training

VERQUA_API_URL = os.getenv("VERQUA_API_URL", "http://127.0.0.1:8790").rstrip("/")
VERQUA_TOKEN = os.getenv("VERQUA_TOKEN", "")
POLL_INTERVAL_SECONDS = max(5, int(os.getenv("VERQUA_POLL_SECONDS", "15")))

app = FastAPI(title="Verqua Auto-LTR Trainer", version="1.0.0")


def _headers() -> dict[str, str]:
    h = {"content-type": "application/json", "accept": "application/json"}
    if VERQUA_TOKEN:
        h["authorization"] = f"Bearer {VERQUA_TOKEN}"
    return h


async def execute_training_job(job: dict[str, Any]) -> None:
    job_id = str(job.get("job_id") or job.get("id"))
    project_id = str(job["project_id"])
    config = job.get("config") or {}
    framework = str(config.get("framework") or "lightgbm")
    cv_folds = int(config.get("cv_folds") or 3)

    async with httpx.AsyncClient(timeout=120.0) as client:
        try:
            await client.post(
                f"{VERQUA_API_URL}/v1/platform/ranking/training-jobs/{job_id}/progress",
                headers=_headers(),
                json={
                    "status": "exporting",
                    "progress_pct": 15,
                    "logs_tail": f"[exporting] exporting JSONL dataset for project {project_id}",
                },
            )
            export_res = await client.post(
                f"{VERQUA_API_URL}/v1/platform/projects/{project_id}/ranking/datasets/export",
                headers=_headers(),
                json={
                    "format": "jsonl",
                    "days": int(config.get("days") or 30),
                    "objective_preset": str(config.get("objective_preset") or "ctr"),
                    "position_debiasing": bool(config.get("position_debiasing", True)),
                    "include_gold_labels": bool(config.get("include_gold_labels", True)),
                    "cluster_id": config.get("cluster_id"),
                },
            )
            export_res.raise_for_status()
            rows = [json.loads(line) for line in export_res.text.splitlines() if line.strip()]

            await client.post(
                f"{VERQUA_API_URL}/v1/platform/ranking/training-jobs/{job_id}/progress",
                headers=_headers(),
                json={
                    "status": "training",
                    "progress_pct": 50,
                    "logs_tail": f"[training] running {framework} GroupKFold ({cv_folds} folds) on {len(rows)} rows",
                },
            )
            result = run_auto_ltr_training(rows, framework=framework, cv_folds=cv_folds)

            await client.post(
                f"{VERQUA_API_URL}/v1/platform/ranking/training-jobs/{job_id}/progress",
                headers=_headers(),
                json={
                    "status": "evaluating",
                    "progress_pct": 85,
                    "logs_tail": f"[evaluating] NDCG@10={result['metrics']['ndcg_10']} (baseline={result['metrics']['baseline_ndcg_10']})",
                },
            )
            complete_res = await client.post(
                f"{VERQUA_API_URL}/v1/platform/ranking/training-jobs/{job_id}/complete",
                headers=_headers(),
                json={
                    **result,
                    "logs_tail": f"[succeeded] exported {result['artifact_format']} ({result['artifact_sha256'][:12]})",
                },
            )
            complete_res.raise_for_status()
        except Exception as exc:
            await client.post(
                f"{VERQUA_API_URL}/v1/platform/ranking/training-jobs/{job_id}/fail",
                headers=_headers(),
                json={"error_message": str(exc), "logs_tail": f"[failed] {exc}"},
            )


@app.get("/healthz")
async def healthz() -> dict[str, Any]:
    return {"ok": True, "service": "verqua-trainer"}


@app.post("/jobs")
async def accept_job(job: dict[str, Any], bg: BackgroundTasks) -> dict[str, Any]:
    bg.add_task(execute_training_job, job)
    return {"accepted": True, "job_id": job.get("job_id") or job.get("id")}


async def _poll_forever() -> None:
    async with httpx.AsyncClient(timeout=30.0) as client:
        while True:
            try:
                res = await client.post(
                    f"{VERQUA_API_URL}/v1/platform/ranking/trainer/claim",
                    headers=_headers(),
                )
                if res.status_code == 200:
                    item = res.json().get("item")
                    if item:
                        await execute_training_job(item)
                        continue
            except Exception:
                pass
            await asyncio.sleep(POLL_INTERVAL_SECONDS)


if __name__ == "__main__" and "--poll" in sys.argv:
    asyncio.run(_poll_forever())
