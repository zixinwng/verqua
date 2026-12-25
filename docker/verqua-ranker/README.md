# verqua-ranker

Stateless HTTP scoring service implementing **Verqua Scoring Protocol v1** (`POST /v1/score` & `GET /healthz`).

## Modes
- **Auto-LTR / BYO-ONNX**: Automatically pulls the bound model artifact from Verqua control plane, validates SHA-256, and hot-swaps zero-downtime.
- **Custom Python Hook**: Inherit `sdk.verqua_ranker_sdk.BaseRanker` and pass `CUSTOM_RANKER_CLASS=your_module:YourRanker`.
- **GPU**: Build with `Dockerfile.gpu` for `onnxruntime-gpu` acceleration.

## Quick Start
```bash
docker run -d --name verqua-ranker -p 8081:8080 \
  -e VERQUA_API_URL="http://localhost:8790" \
  -e VERQUA_TOKEN="<YOUR_TOKEN>" \
  -e VERQUA_ENDPOINT_SLUG="my-ranker" \
  ghcr.io/verqua/verqua-ranker:cpu
```
