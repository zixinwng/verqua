# verqua-trainer

Decoupled CPU-friendly Auto-LTR training container for Verqua supporting **LightGBM (LambdaMART)**, **CatBoost (YetiRank)**, and **XGBoost (rank:ndcg)** with IPW position debiasing, `GroupKFold` validation by `query_hash`, Top-15 feature importances, and ONNX export.

## Usage
```bash
# HTTP dispatch mode (set VERQUA_TRAINER_URL on Verqua API)
docker run -d -p 8090:8090 \
  -e VERQUA_API_URL="http://host.docker.internal:8790" \
  -e VERQUA_TOKEN="<YOUR_TOKEN>" \
  ghcr.io/verqua/verqua-trainer:latest

# Or standalone polling mode
docker run -d \
  -e VERQUA_API_URL="http://host.docker.internal:8790" \
  -e VERQUA_TOKEN="<YOUR_TOKEN>" \
  ghcr.io/verqua/verqua-trainer:latest python -m trainer.worker --poll
```
