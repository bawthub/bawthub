#!/usr/bin/env bash
# First start downloads the AVTR-1 weights (needs HF_TOKEN) and builds the
# TensorRT engines for this GPU into /data; later starts reuse them.
set -euo pipefail
cd /opt/avtr-1
mkdir -p "$AVTR1_LOCAL_STORAGE" "$AVATAR_PORTRAITS_DIR"
R=/opt/avtr-1/.pixi/envs/renderer/bin/python
S=/opt/avtr-1/.pixi/envs/streamer/bin/python
marker="$AVTR1_LOCAL_STORAGE/.bawthub-ready"

if [[ ! -f "$marker" ]]; then
  if [[ -n "${HF_TOKEN:-}" ]]; then export HUGGING_FACE_HUB_TOKEN="$HF_TOKEN"; fi
  echo "avatar: downloading AVTR-1 artifacts into $AVTR1_LOCAL_STORAGE"
  "$R" scripts/download_artifacts.py
  echo "avatar: building TensorRT engines for this GPU (several minutes)"
  "$R" scripts/build_engines.py
  touch "$marker"
fi

exec "$S" -m uvicorn avatar_service.stream_app:app --host "${AVATAR_HOST:-0.0.0.0}" --port "${AVATAR_PORT:-8095}"
