"""Tenant containers get no DNS search domain (TASK-1561).

A container otherwise inherits the Docker host's search domain. With an
in-stack peer stopped, a bare service name such as ``postgres`` expanded to
``postgres.<host domain>`` and the tenant sent its DB login to a LAN server.
Every service in every bootstrap composition must clear the search list.
"""

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
DIGEST = "0" * 64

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
_TOOLS = {"playwright-mcp", "crawl4ai"}
_EXTERNAL_DB = [
    "EXTERNAL_POSTGRES_HOST=db.example.test",
    "EXTERNAL_POSTGRES_USER=fixture",
    "EXTERNAL_POSTGRES_PASSWORD=fixture",
    "EXTERNAL_POSTGRES_DATABASE=fixture",
    "EXTERNAL_FRONTEND_DATABASE_URL=postgresql://fixture:fixture@db.example.test:5432/frontend",
]

# (label, extra manifest lines, services that composition must contain)
COMPOSITIONS = [
    (
        "local-db+pocket+embeddings",
        [
            "VOICE=pocket",
            f"EMBED_IMAGE=ghcr.io/bawthub/embed@sha256:{DIGEST}",
            f"DOCCONV_IMAGE_REF=ghcr.io/bawthub/docconv@sha256:{DIGEST}",
        ],
        {
            "postgres",
            "redis",
            "app",
            "frontend",
            "agent-bridge",
            "workspace",
            "ops-reconciler",
            "local-model-bridge",
            "docconv",
            "pocket-tts",
            "voice-backend",
            "house-h1",
            "house-h2",
        }
        | _TOOLS,
    ),
    (
        "external-db+external-voice",
        [
            "VOICE=external",
            "EXTERNAL_VOICE_URL=http://voice.example.test:8080",
            *_EXTERNAL_DB,
        ],
        {
            "redis",
            "app",
            "frontend",
            "agent-bridge",
            "workspace",
            "ops-reconciler",
            "house-h1",
            "house-h2",
        }
        | _TOOLS,
    ),
    (
        "local-db+voice-off+no-houses+no-tools",
        ["VOICE=off", "HOUSES=0", "AGENT_TOOLS=0"],
        {
            "postgres",
            "redis",
            "app",
            "frontend",
            "agent-bridge",
            "workspace",
            "ops-reconciler",
        },
    ),
    (
        "dev-local-db+voice-off+3-houses",
        ["MODE=dev", "VOICE=off", "HOUSES=3"],
        {
            "postgres",
            "redis",
            "app",
            "frontend",
            "agent-bridge",
            "workspace",
            "ops-reconciler",
            "house-h1",
            "house-h2",
            "house-h3",
        }
        | _TOOLS,
    ),
]


@pytest.mark.parametrize(
    ("label", "extra", "expected"), COMPOSITIONS, ids=[c[0] for c in COMPOSITIONS]
)
def test_every_tenant_service_clears_the_dns_search_domain_and_caps_its_logs(
    tmp_path: Path, label: str, extra: list[str], expected: set[str]
) -> None:
    if shutil.which("docker") is None:
        pytest.skip("Docker Compose CLI unavailable (validated on echo and in CI)")
    manifest = tmp_path / "tenant.env"
    source = tmp_path / "llm-bawt"
    (source / "src").mkdir(parents=True)
    for file in ("pyproject.toml", "uv.lock", "server.sh", "README.md", "LICENSE"):
        (source / file).touch()
    manifest.write_text(
        "\n".join(
            [
                "MODE=prod",
                f"DEV_SOURCE_DIR={source}",
                "LLM_BAWT_POSTGRES_PASSWORD=fixture",
                *_IMAGES,
                f"BAWTHUB_MASTER_KEY_FILE={tmp_path / 'master'}",
                *extra,
            ]
        )
        + "\n"
    )
    result = subprocess.run(
        ["bash", str(DEPLOY / "bootstrap.sh"), "config", "--format", "json"],
        capture_output=True,
        text=True,
        check=False,
        env={
            **os.environ,
            "TENANT_ENV": str(manifest),
            "BAWTHUB_MASTER_KEY": "fixture-key-only",
        },
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    services = json.loads(result.stdout)["services"]

    assert set(services) == expected, label
    leaking = {
        name: svc.get("dns_search")
        for name, svc in services.items()
        if svc.get("dns_search") != ["."]
    }
    assert leaking == {}, (
        f"{label}: services that inherit the host search domain: {leaking}"
    )
    # TASK-4888: a page that breaks out of the browser must not reach Redis,
    # where a bot command could be forged, or the database.
    on_tools = {name for name, svc in services.items() if "tools" in svc["networks"]}
    callers = {
        name
        for name in services
        if name in {"app", "frontend", "agent-bridge"} or name.startswith("house-")
    }
    assert on_tools == (_TOOLS | callers if _TOOLS <= set(services) else set()), label
    for name, svc in services.items():
        wanted = (
            {"tools"}
            if name in _TOOLS
            else {"workspace"}
            if name == "workspace"
            else {"default", "tools"}
            if name in on_tools
            else {"default"}
        )
        if name == "agent-bridge":
            wanted = wanted | {"workspace"}
        assert set(svc["networks"]) == wanted, f"{label}: {name}"
    # TASK-4939: bots run whatever they like in there, so nothing of this
    # computer and no login may be in it.
    workspace = services["workspace"]
    mounts = {m["source"]: m.get("read_only", False) for m in workspace["volumes"]}
    dev = {str(source / "src"): True} if "MODE=dev" in extra else {}
    assert mounts == {
        "workspace-link": True,
        "workspace-files": False,
        "workspace-state": False,
        "skill-sources": True,
        **dev,
    }, label
    assert not {"ports", "extra_hosts", "secrets", "privileged"} & set(workspace), label
    assert set(workspace["environment"]) == {
        "BAWT_WORKSPACE_BRIDGE",
        "BAWT_WORKSPACE_DOOR_PORT",
        "BAWT_WORKSPACE_SECRET_FILE",
        "BAWT_WORKSPACE_REFUSED",
        "BAWT_WORKSPACE_READER",
        "CLAUDE_CODE_SKILLS_PATH",
        "SKILL_SOURCES_CURRENT",
    }, label
    assert workspace["cap_drop"] == ["ALL"], label
    # TASK-5058: Repos shows the bots' projects from there, and never writes to them.
    seen = [
        m for m in services["frontend"]["volumes"] if m["source"] == "workspace-files"
    ]
    assert [(m["target"], m.get("read_only")) for m in seen] == [
        ("/workspace", True)
    ], label
    capped = {"driver": "json-file", "options": {"max-size": "10m", "max-file": "3"}}
    uncapped = [name for name, svc in services.items() if svc.get("logging") != capped]
    assert uncapped == [], f"{label}: services whose logs can fill the disk"
    # TASK-3813: every install records outages from its one frontend (never a
    # house preview, which shares the database) and can mint bot UI sessions.
    writers = [
        name
        for name, svc in services.items()
        if svc.get("environment", {}).get("BAWTHUB_MONITORS_WRITER") == "1"
    ]
    assert writers == ["frontend"], label
    app_env = services["app"]["environment"]
    assert app_env["BAWTHUB_BROWSER_CHECK_INTERNAL_URL"] == "http://frontend:3002"
    web_env = services["frontend"]["environment"]
    assert app_env["BAWTHUB_BROWSER_CHECK_ORIGIN"] == (
        web_env["BAWTHUB_AUTH_URL"] or web_env["AGENT_ORIGIN"]
    )
    # TASK-2130: agents that read the Crawl4AI bearer write it into their MCP
    # settings once at boot, so they must not start before the app (which
    # exports it during startup) is healthy.
    if "crawl4ai" in services:
        early = {
            name: services[name]["depends_on"]["app"]["condition"]
            for name in services
            if name == "agent-bridge" or name.startswith("house-")
            if services[name]["depends_on"]["app"]["condition"] != "service_healthy"
        }
        assert early == {}, f"{label}: start before the token export: {early}"
