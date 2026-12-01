"""The retired vault key never reaches a running tenant service (TASK-1477).

A legacy manifest may still set BAWTHUB_MASTER_KEY. The app reads the
manifest as an env_file, so without an override the key would land in the
app container's environment. Only ``bootstrap.sh import-vault`` uses the key,
as a read-only file mount on a one-shot container. Check the merged config,
not the compose text: env_file expansion is what leaks.
"""

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
DIGEST = "0" * 64
SENTINEL = "legacy-vault-key-sentinel-0123456789"

_IMAGES = [
    f"APP_IMAGE_REF=ghcr.io/bawthub/app@sha256:{DIGEST}",
    f"POCKET_IMAGE_REF=ghcr.io/bawthub/pocket-tts@sha256:{DIGEST}",
    f"VOICE_BACKEND_IMAGE_REF=ghcr.io/bawthub/voice-backend@sha256:{DIGEST}",
    f"TENANT_FRONTEND_IMAGE_REF=ghcr.io/bawthub/tenant-frontend@sha256:{DIGEST}",
    f"AGENT_BRIDGE_IMAGE_REF=ghcr.io/bawthub/agent-bridge@sha256:{DIGEST}",
    f"OPS_WORKER_IMAGE_REF=ghcr.io/bawthub/ops-worker@sha256:{DIGEST}",
    f"PLAYWRIGHT_MCP_IMAGE_REF=docker.io/mcp/playwright@sha256:{DIGEST}",
    f"CRAWL4AI_IMAGE_REF=docker.io/unclecode/crawl4ai:0.9.0@sha256:{DIGEST}",
]
_EXTERNAL_DB = [
    "EXTERNAL_POSTGRES_HOST=db.example.test",
    "EXTERNAL_POSTGRES_USER=fixture",
    "EXTERNAL_POSTGRES_PASSWORD=fixture",
    "EXTERNAL_POSTGRES_DATABASE=fixture",
    "EXTERNAL_FRONTEND_DATABASE_URL=postgresql://fixture:fixture@db.example.test:5432/frontend",
]
COMPOSITIONS = {
    "local-db+pocket": ["VOICE=pocket"],
    "external-db+voice-off": ["VOICE=off", *_EXTERNAL_DB],
}


@pytest.mark.parametrize("extra", COMPOSITIONS.values(), ids=COMPOSITIONS.keys())
def test_a_legacy_manifest_key_reaches_no_service(
    tmp_path: Path, extra: list[str]
) -> None:
    if shutil.which("docker") is None:
        pytest.skip("Docker Compose CLI unavailable (validated on echo and in CI)")
    manifest = tmp_path / "tenant.env"
    manifest.write_text(
        "\n".join(
            [
                "MODE=prod",
                "LLM_BAWT_POSTGRES_PASSWORD=fixture",
                *_IMAGES,
                f"BAWTHUB_MASTER_KEY_FILE={tmp_path / 'master'}",
                f"BAWTHUB_MASTER_KEY={SENTINEL}",
                *extra,
            ]
        )
        + "\n"
    )
    env = {
        k: v for k, v in os.environ.items() if not k.startswith("BAWTHUB_MASTER_KEY")
    }
    result = subprocess.run(
        ["bash", str(DEPLOY / "bootstrap.sh"), "config", "--format", "json"],
        capture_output=True,
        text=True,
        check=False,
        env={**env, "TENANT_ENV": str(manifest)},
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    services = json.loads(result.stdout)["services"]
    assert services["app"]["environment"].get("BAWTHUB_MASTER_KEY") == ""
    holding = sorted(
        name for name, svc in services.items() if SENTINEL in json.dumps(svc)
    )
    assert holding == []
    # `config` never persists the key; only import-vault does.
    assert not (tmp_path / "master").exists()
