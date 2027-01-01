"""Offline tenant Compose contract: no image builds, no host mounts beyond the generated house pool, correct voice mode."""

import hashlib
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
DIGEST = "0" * 64


# A public export ships the pins its release's pin commit fills in blank
# (TASK-2589), so fixtures give each blank pin a published-shape digest.
_PIN_PACKAGES = {
    "TENANT_FRONTEND": "frontend",
    "POCKET": "pocket-tts",
    "MOSHI": "moshi-server",
}


def fill_blank_pins(text: str) -> str:
    def fill(match: "re.Match[str]") -> str:
        key = match[1]
        name = _PIN_PACKAGES.get(key, key.lower().replace("_", "-"))
        digest = hashlib.sha256(key.encode()).hexdigest()
        return f"{key}_IMAGE_REF=ghcr.io/bawthub/public-{name}@sha256:{digest}"

    return re.sub(r"^([A-Z_]+)_IMAGE_REF=$", fill, text, flags=re.M)


@pytest.mark.parametrize("mode", ["pocket", "live", "external", "off"])
@pytest.mark.parametrize("subject_policy", [None, "anonymous"])
@pytest.mark.parametrize("cpu_stt", [False, True])
@pytest.mark.parametrize("houses", [0, 2])
@pytest.mark.parametrize("access", ["trusted-lan", "signin"])
def test_tenant_voice_compose_modes(
    tmp_path: Path,
    mode: str,
    subject_policy: str | None,
    cpu_stt: bool,
    houses: int,
    access: str,
) -> None:
    if shutil.which("docker") is None:
        pytest.skip("Docker Compose CLI unavailable (validated on echo and in CI)")
    manifest = tmp_path / "tenant.env"
    manifest.write_text(
        "\n".join(
            [
                "MODE=prod",
                # TASK-2390: a fresh install defaults to signin; pin both modes.
                f"ACCESS={access}",
                "LLM_BAWT_PUBLIC_ORIGIN=https://hub.example.com",
                f"VOICE={mode}",
                f"HOUSES={houses}",
                "LLM_BAWT_POSTGRES_PASSWORD=fixture",
                f"APP_IMAGE_REF=ghcr.io/bawthub/app@sha256:{DIGEST}",
                f"POCKET_IMAGE_REF=ghcr.io/bawthub/pocket-tts@sha256:{DIGEST}",
                f"VOICE_BACKEND_IMAGE_REF=ghcr.io/bawthub/voice-backend@sha256:{DIGEST}",
                *(
                    [f"CPU_STT_IMAGE_REF=ghcr.io/bawthub/cpu-stt@sha256:{DIGEST}"]
                    if cpu_stt
                    else []
                ),
                f"TENANT_FRONTEND_IMAGE_REF=ghcr.io/bawthub/tenant-frontend@sha256:{DIGEST}",
                f"AGENT_BRIDGE_IMAGE_REF=ghcr.io/bawthub/agent-bridge@sha256:{DIGEST}",
                f"OPS_WORKER_IMAGE_REF=ghcr.io/bawthub/ops-worker@sha256:{DIGEST}",
                f"PLAYWRIGHT_MCP_IMAGE_REF=docker.io/mcp/playwright@sha256:{DIGEST}",
                f"CRAWL4AI_IMAGE_REF=docker.io/unclecode/crawl4ai:0.9.0@sha256:{DIGEST}",
                "EXTERNAL_VOICE_URL=http://voice.example:8080",
                f"BAWTHUB_MASTER_KEY_FILE={tmp_path / 'master'}",
                *(
                    [f"BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY={subject_policy}"]
                    if subject_policy
                    else []
                ),
            ]
        )
        + "\n"
    )
    env = {
        **os.environ,
        "TENANT_ENV": str(manifest),
        "BAWTHUB_MASTER_KEY": "fixture-key-only",
        "BRIDGE_CLAUDE_TOKEN_SECRET": "t" * 64,
    }
    result = subprocess.run(
        ["bash", str(DEPLOY / "bootstrap.sh"), "config", "--format", "json"],
        capture_output=True,
        text=True,
        check=False,
        env=env,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    config = json.loads(result.stdout)
    services = config["services"]
    assert ("pocket-tts" in services) is (mode == "pocket")
    assert ("voice-backend" in services) is (mode in ("pocket", "live"))
    assert ("cpu-stt" in services) is (mode == "pocket" and cpu_stt)
    # TASK-4107: speech gets more CPU weight than everything else on the host.
    weighted = {name for name, service in services.items() if service.get("cpu_shares")}
    assert weighted == {"pocket-tts", "voice-backend", "cpu-stt"} & set(services)
    assert all(services[name]["cpu_shares"] == 4096 for name in weighted)
    assert services["app"]["image"] == f"ghcr.io/bawthub/app@sha256:{DIGEST}"
    assert services["frontend"]["image"] == (
        f"ghcr.io/bawthub/tenant-frontend@sha256:{DIGEST}"
    )
    signin = access == "signin"
    frontend_env = services["frontend"]["environment"]
    assert frontend_env["BAWTHUB_AUTH_SESSIONS"] == ("on" if signin else "off")
    assert frontend_env["BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY"] == (
        subject_policy or ("anonymous" if signin else "selected-subject")
    )
    if signin:
        assert frontend_env["BAWTHUB_AUTH_URL"] == "https://hub.example.com"
    app_ports = services["app"].get("ports", [])
    assert app_ports
    assert {port.get("host_ip", "") for port in app_ports} == (
        {"127.0.0.1"} if signin else {""}
    )
    # TASK-5133: a copying mount of the still-empty volume takes it from the app.
    config_mounts = {
        name: volume.get("volume", {}).get("nocopy")
        for name, service in services.items()
        for volume in service.get("volumes", [])
        if volume.get("source") == "app-config"
    }
    assert config_mounts["app"] and all(config_mounts.values()), config_mounts
    frontend_workspace = [
        volume
        for volume in services["frontend"]["volumes"]
        if volume["target"] == "/repos"
    ]
    assert len(frontend_workspace) == 1
    assert frontend_workspace[0]["source"] == "bridge-dev"
    assert frontend_workspace[0]["read_only"] is True
    assert any(
        volume["source"] == "bridge-dev"
        and volume["target"] == "/home/bridge/dev"
        and not volume.get("read_only", False)
        for volume in services["agent-bridge"]["volumes"]
    )
    # TASK-1292: the app reads only LLM_BAWT_-prefixed env. Without the
    # prefixed URL the agent Redis transport never starts and /v1/ws is 503.
    app_env = services["app"]["environment"]
    assert app_env["LLM_BAWT_REDIS_URL"] == "redis://redis:6379/0"
    assert app_env["REDIS_URL"] == app_env["LLM_BAWT_REDIS_URL"]
    # TASK-837: explicit app transport fallback (runtime DB override is optional).
    assert app_env["LLM_BAWT_WORKSPACE_BRIDGE_URL"] == "http://agent-bridge:8681"
    # TASK-1293: every tenant runs one agent bridge for its first agent. It
    # reaches the app by service name and holds no provider credentials.
    bridge = services["agent-bridge"]
    assert bridge["image"] == f"ghcr.io/bawthub/agent-bridge@sha256:{DIGEST}"
    bridge_env = bridge["environment"]
    assert bridge_env["LLM_BAWT_API_URL"] == "http://app:8642"
    assert bridge_env["CLAUDE_CODE_BAWTHUB_MCP_URL"] == "http://app:8001/mcp"
    assert bridge_env["REDIS_URL"] == app_env["REDIS_URL"]
    # TASK-4897: the app holds the broker secret; no bot's container is given it.
    assert app_env["BRIDGE_CLAUDE_TOKEN_SECRET"] == "t" * 64
    for name, service in services.items():
        if name == "agent-bridge" or name.startswith("house-h"):
            assert "t" * 64 not in json.dumps(service), name
    assert not any(key.endswith("_API_KEY") for key in bridge_env)
    git_config = {
        bridge_env[f"GIT_CONFIG_KEY_{index}"]: bridge_env[f"GIT_CONFIG_VALUE_{index}"]
        for index in range(int(bridge_env["GIT_CONFIG_COUNT"]))
    }
    assert git_config == {
        "credential.https://github.com.helper": "bawthub",
        "credential.https://github.com.useHttpPath": "true",
        "url.https://github.com/.insteadOf": "git@github.com:",
        "safe.directory": "/home/bridge/dev/llm-bawt",
    }
    # Repeated keys: both source checkouts are safe directories (TASK-2902).
    assert [
        bridge_env[f"GIT_CONFIG_VALUE_{index}"]
        for index in range(int(bridge_env["GIT_CONFIG_COUNT"]))
        if bridge_env[f"GIT_CONFIG_KEY_{index}"] == "safe.directory"
    ] == ["/home/bridge/dev/bawthub", "/home/bridge/dev/llm-bawt"]
    assert not any(key.startswith("GITHUB_APP_") for key in bridge_env)
    assert "env_file" not in bridge
    assert "ports" not in bridge
    assert all("build" not in service for service in services.values())
    # The app always mounts the canonical house pool directory read-only,
    # including HOUSES=0 (an explicitly configured empty pool, TASK-2396).
    # The other host binds are the ops runner's Docker socket (TASK-2128) and
    # the browser's read-only UI forwarding script (TASK-3813).
    # TASK-2842: secret files are bound under /run/secrets and must refuse a
    # missing source instead of creating a directory.
    all_binds = [
        (name, volume)
        for name, service in services.items()
        for volume in service.get("volumes", [])
        if volume.get("type") == "bind"
    ]
    secret_binds = [v for _, v in all_binds if v["target"].startswith("/run/secrets/")]
    assert secret_binds
    for volume in secret_binds:
        assert volume.get("read_only") is True
        # `docker compose config` omits create_host_path when false, so
        # absent means off; a rendered `true` would mean a directory fallback.
        assert volume.get("bind", {}).get("create_host_path") is not True
    binds = [b for b in all_binds if not b[1]["target"].startswith("/run/secrets/")]
    expected_binds: list[tuple[str, str, bool | None]] = [
        ("app", "/run/llm-bawt-house-pool", True),
        ("ops-reconciler", "/var/run/docker.sock", None),
        # TASK-3813: the script that lets the bots' browser reach the UI.
        ("playwright-mcp", "/opt/playwright-ui-forward.cjs", True),
        # TASK-2902: the installer's source checkouts, writable by the bots.
        ("agent-bridge", "/home/bridge/dev/bawthub", None),
        ("agent-bridge", "/home/bridge/dev/llm-bawt", None),
        # TASK-4897: the broker secret, in a folder only root can enter.
        *(
            (name, "/run/bawt-root/bridge-token-secret", True)
            for name in ("agent-bridge", *(f"house-h{i}" for i in range(1, houses + 1)))
        ),
        # Houses are bot workspaces too: each gets the same pair.
        *(
            (f"house-h{index}", f"/home/bridge/dev/{repo}", None)
            for index in range(1, houses + 1)
            for repo in ("bawthub", "llm-bawt")
        ),
    ]
    for _, volume in binds:
        if volume["target"].startswith("/home/bridge/dev/"):
            # Default: the default tenant's state dir, source/<repo>.
            repo = volume["target"].rsplit("/", 1)[1]
            assert volume["source"].endswith(f"/bawthub/bawthub/source/{repo}")
            assert volume.get("bind", {}).get("create_host_path") is not True
    assert sorted(
        (name, volume["target"], volume.get("read_only")) for name, volume in binds
    ) == sorted(expected_binds)
    assert "ports" not in services["ops-reconciler"]
    # Only the bundled voice backend reads the token by group; house previews
    # no longer get it (TASK-4024).
    assert app_env.get("BAWTHUB_SERVICE_TOKEN_EXPORT_GID") == (
        "1000" if mode in ("pocket", "live") else None
    )
    if mode == "pocket":
        assert services["pocket-tts"]["image"].endswith(DIGEST)
        assert services["voice-backend"]["image"].endswith(DIGEST)
        assert "pocket-model-cache" in str(config["volumes"])
        assert (
            services["voice-backend"]["environment"]["BAWTHUB_TTS_DEFAULT_PROVIDER"]
            == "pocket"
        )
        backend = services["voice-backend"]
        assert "1000" in backend["group_add"]
        assert app_env["BAWTHUB_SERVICE_TOKEN_EXPORT_UID"] == "1001"
        if cpu_stt:
            assert backend["environment"]["BAWTHUB_STT_PROVIDER"] == "vosk"
            assert backend["environment"]["BAWTHUB_STT_URL"] == "ws://cpu-stt:8080"
            assert services["cpu-stt"]["image"].endswith(DIGEST)
            assert "gpus" not in services["cpu-stt"]
            assert "devices" not in services["cpu-stt"]
            assert backend["depends_on"]["cpu-stt"]["condition"] == "service_healthy"
        else:
            assert (
                backend["environment"]["BAWTHUB_STT_URL"] == "ws://unavailable-stt:8080"
            )
    if mode == "live":
        # The call relay alone: nothing it needs may be a local speech model.
        backend = services["voice-backend"]
        assert set(backend["depends_on"]) == {"app"}
        assert backend["environment"]["BAWTHUB_STT_URL"] == ""
    if mode != "off":
        assert services["frontend"]["environment"][
            "BAWTHUB_VOICE_BACKEND_URL"
        ].startswith("http")


def test_shipped_manifest_resolves_published_images(tmp_path: Path) -> None:
    if shutil.which("docker") is None:
        pytest.skip("Docker Compose CLI unavailable (validated on echo and in CI)")
    manifest = tmp_path / "tenant.env"
    example = fill_blank_pins((DEPLOY / "tenant.env.example").read_text())
    manifest.write_text(example + "\nLLM_BAWT_POSTGRES_PASSWORD=fixture\n")
    result = subprocess.run(
        ["bash", str(DEPLOY / "bootstrap.sh"), "config", "--format", "json"],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, "TENANT_ENV": str(manifest)},
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    services = json.loads(result.stdout)["services"]
    pins = dict(
        line.split("=", 1)
        for line in example.splitlines()
        if not line.startswith("#") and "_IMAGE_REF=" in line
    )
    # Private releases pin the original packages, public ones public-* (TASK-2589).
    for service, key, repo in (
        ("app", "APP_IMAGE_REF", "app"),
        ("agent-bridge", "AGENT_BRIDGE_IMAGE_REF", "agent-bridge"),
        ("frontend", "TENANT_FRONTEND_IMAGE_REF", "frontend"),
        ("voice-backend", "VOICE_BACKEND_IMAGE_REF", "voice-backend"),
        ("pocket-tts", "POCKET_IMAGE_REF", "pocket-tts"),
        ("cpu-stt", "CPU_STT_IMAGE_REF", "cpu-stt"),
    ):
        assert re.fullmatch(
            rf"ghcr\.io/bawthub/(public-)?{repo}@sha256:[0-9a-f]{{64}}", pins[key]
        ), key
        assert services[service]["image"] == pins[key]
    assert all("build" not in service for service in services.values())


@pytest.mark.parametrize(
    ("extra", "error"),
    [
        ("MOSHI_TTS_URL=ws://192.168.1.20:8089", None),
        ("MOSHI_TTS_URL=wss://moshi.example.com", None),
        ("MOSHI_TTS_URL=ws://user:pw@192.168.1.20:8089", "credential-free"),
        ("MOSHI_TTS_URL=http://192.168.1.20:8089", "credential-free"),
        ("MOSHI_TTS_URL=ws://192.168.1.20:8089/api", "credential-free"),
        ("MOSHI_TTS_URL=ws://192.168.1.20:8089\nVOICE=off", "requires VOICE=pocket"),
    ],
)
def test_remote_moshi_tts_url(tmp_path: Path, extra: str, error: str | None) -> None:
    """MOSHI_TTS_URL wires a LAN moshi-server into the Pocket voice backend."""
    if shutil.which("docker") is None:
        pytest.skip("Docker Compose CLI unavailable (validated on echo and in CI)")
    manifest = tmp_path / "tenant.env"
    example = fill_blank_pins((DEPLOY / "tenant.env.example").read_text())
    manifest.write_text(f"{example}\nLLM_BAWT_POSTGRES_PASSWORD=fixture\n{extra}\n")
    result = subprocess.run(
        ["bash", str(DEPLOY / "bootstrap.sh"), "config", "--format", "json"],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, "TENANT_ENV": str(manifest)},
        timeout=30,
    )
    if error:
        assert result.returncode != 0
        assert error in result.stderr
        return
    assert result.returncode == 0, result.stderr
    backend = json.loads(result.stdout)["services"]["voice-backend"]["environment"]
    assert backend["BAWTHUB_TTS_URL"] == extra.split("=", 1)[1]
    assert backend["BAWTHUB_TTS_DEFAULT_PROVIDER"] == "pocket"


def test_fresh_tenant_defaults_to_signin(tmp_path: Path) -> None:
    """Leaving ACCESS unset must not silently choose sessionless legacy mode."""
    if shutil.which("docker") is None:
        pytest.skip("Docker Compose CLI unavailable (validated on echo and in CI)")
    manifest = tmp_path / "tenant.env"
    manifest.write_text(
        fill_blank_pins((DEPLOY / "tenant.env.example").read_text())
        + f"\nTENANT_NAME=fixture-signin-{tmp_path.name.replace('_', '-')}\n"
        + f"BAWTHUB_MASTER_KEY_FILE={tmp_path / 'master'}\n"
        + "LLM_BAWT_POSTGRES_PASSWORD=fixture\n"
        + "LLM_BAWT_PUBLIC_ORIGIN=https://hub.example.com\n"
    )
    assert not any(
        line.startswith("ACCESS=") for line in manifest.read_text().splitlines()
    )
    env = {
        key: value
        for key, value in os.environ.items()
        if key
        not in {
            "ACCESS",
            "BAWTHUB_AUTH_SESSIONS",
            "BAWTHUB_IDENTITY_HEADERS",
            "BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY",
            "BAWTHUB_AUTH_URL",
            "PUBLISH_APP_PORTS",
            "LLM_BAWT_SECRET_KEY_FILE",
            "BRIDGE_CLAUDE_TOKEN_SECRET_FILE",
        }
    }
    # bootstrap treats "cannot ask the daemon" as an existing install, so a
    # Docker CLI without a reachable daemon (test-run containers) would pick
    # trusted-lan. Answer the existence probes as empty; everything else,
    # including `docker compose config`, goes to the real CLI.
    shim_dir = tmp_path / "bin"
    shim_dir.mkdir()
    shim = shim_dir / "docker"
    shim.write_text(
        "#!/bin/sh\n"
        'case "$1" in ps|volume) exit 0 ;; esac\n'
        f'exec {shutil.which("docker")} "$@"\n'
    )
    shim.chmod(0o755)
    env["PATH"] = f"{shim_dir}{os.pathsep}{env.get('PATH', '')}"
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
    frontend_env = services["frontend"]["environment"]
    assert frontend_env["BAWTHUB_AUTH_SESSIONS"] == "on"
    assert frontend_env["BAWTHUB_IDENTITY_HEADERS"] == "untrusted"
    assert frontend_env["BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY"] == "anonymous"
    assert frontend_env["BAWTHUB_AUTH_URL"] == "https://hub.example.com"
    assert {port["host_ip"] for port in services["app"]["ports"]} == {"127.0.0.1"}


def test_voice_proxy_credential_only_for_bundled_backend() -> None:
    """TASK-2235: bundled voice requires the proxy credential; external never gets it."""
    from ruamel.yaml import YAML

    load = lambda name: YAML(typ="safe").load((DEPLOY / "compose" / name).read_text())  # noqa: E731
    bundled = load("docker-compose.voice.yml")["services"]
    backend_env = bundled["voice-backend"]["environment"]
    token = "/run/bawthub-service-token/token"
    assert f"BAWTHUB_VOICE_REQUIRE_PROXY_TOKEN_FILE={token}" in backend_env
    assert (
        f"service-token:{Path(token).parent}:ro" in bundled["voice-backend"]["volumes"]
    )
    assert (
        f"BAWTHUB_VOICE_PROXY_TOKEN_FILE={token}" in bundled["frontend"]["environment"]
    )
    assert "BAWTHUB_SERVICE_TOKEN_EXPORT_GID=1000" in bundled["app"]["environment"]
    assert bundled["voice-backend"]["group_add"] == ["1000"]
    # TASK-3818: announcements render on the same backend, with the credential.
    assert "LLM_BAWT_VOICE_URL=http://voice-backend:80" in bundled["app"]["environment"]
    assert (
        "LLM_BAWT_VOICE_BACKEND_ORIGINS=http://voice-backend:80"
        in bundled["app"]["environment"]
    )
    external = (DEPLOY / "compose" / "docker-compose.external-voice.yml").read_text()
    assert "BAWTHUB_VOICE_PROXY_TOKEN_FILE" not in external
    assert (
        "LLM_BAWT_VOICE_URL=" in external
        and "LLM_BAWT_VOICE_BACKEND_ORIGINS" not in external
    )
