"""Connected GitHub credentials must reach Git through an authenticated broker."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import Any

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
TOKEN_DIR = "/run/bridge-tokens"
TOKEN_FILE = f"{TOKEN_DIR}/git-credential"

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


def _assert_git_credential_gate_reaches_bridge_and_houses(
    tmp_path: Path,
    agent_tools: str,
    access: str,
) -> None:
    manifest = tmp_path / "tenant.env"
    manifest.write_text(
        fill_blank_pins((DEPLOY / "tenant.env.example").read_text())
        + f"\nTENANT_NAME=fixture-git-{tmp_path.name.replace('_', '-')}\n"
        + f"ACCESS={access}\nAGENT_TOOLS={agent_tools}\nHOUSES=1\nVOICE=off\n"
        + "LLM_BAWT_PUBLIC_ORIGIN=https://hub.example.com\n"
        + "LLM_BAWT_POSTGRES_PASSWORD=fixture\n"
    )
    result = subprocess.run(
        ["bash", str(DEPLOY / "bootstrap.sh"), "config", "--format", "json"],
        env={**os.environ, "TENANT_ENV": str(manifest)},
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    config = json.loads(result.stdout)
    services = config["services"]
    app_env = services["app"]["environment"]
    assert app_env["BRIDGE_GIT_CREDENTIAL_TOKEN_EXPORT_FILE"] == TOKEN_FILE
    assert app_env["BRIDGE_TOKEN_EXPORT_UID"] == "1000"

    def token_mount(service: dict[str, Any]) -> dict[str, Any]:
        mounts = [
            volume
            for volume in service.get("volumes", [])
            if volume["target"] == TOKEN_DIR
        ]
        assert len(mounts) == 1
        assert mounts[0]["source"] == "bridge-tokens"
        return mounts[0]

    assert not token_mount(services["app"]).get("read_only", False)
    for name in ("agent-bridge", "house-h1"):
        reader = services[name]
        env = reader["environment"]
        assert env["BRIDGE_GIT_CREDENTIAL_TOKEN_FILE"] == TOKEN_FILE
        assert token_mount(reader)["read_only"] is True
        assert env["GIT_CONFIG_KEY_0"] == "credential.https://github.com.helper"
        assert env["GIT_CONFIG_VALUE_0"] == "bawthub"
        assert not env.get("BRIDGE_GIT_CREDENTIAL_TOKEN")
        assert not any(key.startswith("GITHUB_APP_") for key in env)
        assert ("CRAWL4AI_API_TOKEN_FILE" in env) is (agent_tools == "1")
    assert not any(
        volume["target"] == TOKEN_DIR
        for volume in services["frontend"].get("volumes", [])
    )
    assert "bridge-tokens" in config["volumes"]


@unittest.skipUnless(shutil.which("docker"), "Docker Compose CLI unavailable")
class TenantGitCredentialTests(unittest.TestCase):
    def test_git_gate_in_all_access_and_tool_modes(self):
        for agent_tools in ("0", "1"):
            for access in ("signin", "trusted-lan"):
                with self.subTest(agent_tools=agent_tools, access=access):
                    with tempfile.TemporaryDirectory(prefix="tenant-git-") as root:
                        _assert_git_credential_gate_reaches_bridge_and_houses(
                            Path(root),
                            agent_tools,
                            access,
                        )


if __name__ == "__main__":
    unittest.main()
