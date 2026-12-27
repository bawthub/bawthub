# Pre-built image for RTX 50 series (Blackwell) — everything compiled at build time.
# Only configs and model cache need to be mounted at runtime.
FROM nvidia/cuda:12.8.1-devel-ubuntu22.04@sha256:a99a1860ba8e2916e5c3e73b72ec4c4301653a84586e05bfc9a2aa2d58027e97 AS builder

ENV DEBIAN_FRONTEND=noninteractive

# OS dependencies
RUN apt-get update && apt-get install -y \
    curl \
    build-essential \
    ca-certificates \
    libssl-dev \
    git \
    pkg-config \
    cmake \
    wget \
    --no-install-recommends && \
    rm -rf /var/lib/apt/lists/*

# Rust toolchain
RUN curl https://sh.rustup.rs -sSf | sh -s -- -y
ENV PATH="/root/.cargo/bin:$PATH"

# uv (Python package manager)
COPY --from=ghcr.io/astral-sh/uv:0.7.2 /uv /uvx /bin/

WORKDIR /app

# ---------- Python venv + dependencies ----------
# Fetch moshi's locked dependency definitions
RUN wget -q https://raw.githubusercontent.com/kyutai-labs/moshi/bf359af7694add34c13e65d2f009f0cb474d87cc/rust/moshi-server/pyproject.toml && \
    wget -q https://raw.githubusercontent.com/kyutai-labs/moshi/bf359af7694add34c13e65d2f009f0cb474d87cc/rust/moshi-server/uv.lock

# Create venv and install base Python deps
RUN uv venv /app/.venv && \
    . /app/.venv/bin/activate && \
    uv sync --locked --active

# Upgrade PyTorch to cu128 for Blackwell (RTX 50 series) support.
# Pin to 2.7.0 — stable release; later versions use more VRAM.
RUN . /app/.venv/bin/activate && \
    uv pip install pip && \
    pip uninstall -y torch torchvision torchaudio 2>/dev/null; \
    pip install torch==2.7.0 torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128

# Newer moshi Python package than the locked one (RTX 50 compat), pinned to the
# commit (0.2.13) this image has been running with.
# --no-deps prevents moshi's torch<2.10 constraint from downgrading our pinned torch.
RUN . /app/.venv/bin/activate && \
    pip install --no-deps -U "git+https://github.com/kyutai-labs/moshi.git@e6a55d2722a65870ef52a6c9f6ecfc0e90f38362#egg=moshi&subdirectory=moshi"

# ---------- Rust binary ----------
# pyo3 needs Python visible during Rust compilation.
# CUDA_COMPUTE_CAP tells bindgen_cuda the target GPU arch without needing nvidia-smi
# at build time. 120 = RTX 50 series (Blackwell / compute capability 12.0).
RUN . /app/.venv/bin/activate && \
    CUDA_COMPUTE_CAP=120 \
    CARGO_TARGET_DIR=/app/target \
    cargo install --root /app/moshi-bin --features cuda moshi-server@0.6.4

# Remove unlisted developer tools before the venv crosses into the runtime.
# Deleting them after COPY would still redistribute them in an earlier layer.
COPY strip_nvidia_wheel_tools.py /tmp/strip_nvidia_wheel_tools.py
RUN /app/.venv/bin/python /tmp/strip_nvidia_wheel_tools.py /app/.venv

# ============================================================
# Runtime image — CUDA runtime libraries only; the NVIDIA container
# toolkit provides the host driver. Never copy the builder's CUDA tree.
# ============================================================
FROM nvidia/cuda:12.8.1-runtime-ubuntu22.04@sha256:4a801ef9232d2b05e69df4eb8aa054dbbe2824e5499e1e6e857320bb01ac41a9 AS runtime

ENV DEBIAN_FRONTEND=noninteractive

# Triton uses the host C compiler to create Python launchers on first
# synthesis. This does not require the CUDA compiler, profiler or debugger.
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gcc \
    libc6-dev \
    libssl3 && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy the server and its embedded-Python runtime, not the build workspace.
COPY --from=builder /app/.venv /app/.venv
COPY --from=builder /app/moshi-bin/bin/moshi-server /app/moshi-bin/bin/moshi-server
# uv installs a standalone Python that the venv symlinks to
COPY --from=builder /root/.local/share/uv/python /root/.local/share/uv/python

# Configs will be mounted or copied
COPY configs/ /app/configs/

ENV PATH="/app/.venv/bin:/app/moshi-bin/bin:$PATH"
ENV VIRTUAL_ENV="/app/.venv"
ENV RUST_BACKTRACE=1

EXPOSE 8080

HEALTHCHECK --start-period=60s \
    CMD curl --fail http://localhost:8080/api/build_info || exit 1

# Fetch the compiler at install, never in a distributed image layer.
COPY fetch_ptxas.sh moshi-server.NOTICE /app/

# Thin entrypoint: provision local-only inputs and start the server.
COPY <<'ENTRYPOINT' /app/entrypoint.sh
#!/bin/bash
set -e

source /app/.venv/bin/activate

python_libdir=$(python -c 'import sysconfig; print(sysconfig.get_config_var("LIBDIR"))')
export LD_LIBRARY_PATH="$python_libdir${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

# Forward HF token
if [[ -z "${HF_TOKEN:-}" ]] && [[ -n "${HUGGING_FACE_HUB_TOKEN:-}" ]]; then
    export HF_TOKEN="$HUGGING_FACE_HUB_TOKEN"
fi

# Opt-in: fetch the pinned, SHA-256-checked model files into MOSHI_MODELS_DIR
# and start from a config that loads them locally instead of hf:// latest.
if [[ -n "${MOSHI_MODELS_DIR:-}" ]]; then
    mapfile -d '' args < <(python /app/pinned_models.py prepare "$MOSHI_MODELS_DIR" "$@")
    [[ ${#args[@]} -gt 0 ]] || exit 1
    set -- "${args[@]}"
fi

ptxas=$(bash /app/fetch_ptxas.sh)
export TRITON_PTXAS_PATH="$ptxas"
# Triton 3.3.0 constructs the env key from the literal ptxas-blackwell name.
exec env "TRITON_PTXAS-BLACKWELL_PATH=$ptxas" /app/moshi-bin/bin/moshi-server "$@"
ENTRYPOINT
COPY pinned_models.py tts_voices_manifest.json /app/
RUN chmod +x /app/entrypoint.sh

ENTRYPOINT ["/app/entrypoint.sh"]
