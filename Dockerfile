FROM ghcr.io/astral-sh/uv:0.6.17-debian AS build
WORKDIR /app

# Python goes where any user can run it: uv's default is under /root.
ENV UV_COMPILE_BYTECODE=1 UV_LOCKED=1 UV_PYTHON_INSTALL_DIR=/opt/uv-python

RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    uv sync --no-dev --no-install-project

# Voice-call speaker filter model (TASK-2957): 3D-Speaker CAM++, Apache-2.0.
ADD --checksum=sha256:98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5 \
    https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx \
    /opt/bawthub/models/speaker/campplus.onnx
COPY pyproject.toml uv.lock README.md LICENSE voices.yaml ./
COPY bawthub/ ./bawthub/
RUN --mount=type=cache,target=/root/.cache/uv uv sync --no-dev
ENV HOSTNAME="0.0.0.0"

HEALTHCHECK --start-period=15s \
    CMD curl --fail http://localhost:80/v1/health || exit 1

FROM build AS prod
# Running through uvicorn directly to be able to deactive the Websocket per message deflate which is slowing
# down the replies by a few ms.
CMD ["uv", "run", "--no-dev", "uvicorn", "bawthub.main_websocket:app", "--host", "0.0.0.0", "--port", "80", "--ws-per-message-deflate=false"]


FROM build AS hot-reloading
# uid 1001 owns the checkout and the token volumes the containers share, and is
# the frontend images' user too. The code and environment stay read-only to it.
# The downloaded speaker model is root-only until the chmod.
RUN useradd --uid 1001 --create-home bawthub && chmod -R a+rX /opt/bawthub
USER bawthub
CMD ["/app/.venv/bin/uvicorn", "bawthub.main_websocket:app", "--reload", "--host", "0.0.0.0", "--port", "80", "--ws-per-message-deflate=false"]
