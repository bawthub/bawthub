"""The wire switch must ship legacy on every bundled frontend/backend."""

from pathlib import Path

import pytest
from ruamel.yaml import YAML

ROOT = Path(__file__).resolve().parents[1]
MODE = "BAWTHUB_VOICE_PROXY_AUTH_MODE"
DEFAULT = f"{MODE}=${{{MODE}-legacy}}"


@pytest.mark.parametrize(
    ("filename", "services"),
    [
        (
            "deploy/compose/docker-compose.voice.yml",
            ("frontend", "voice-backend"),
        ),
    ],
)
def test_bundled_peers_share_one_legacy_default(
    filename: str, services: tuple[str, ...]
) -> None:
    config = YAML(typ="safe").load((ROOT / filename).read_text())
    for service in services:
        entries = config["services"][service]["environment"]
        assert [value for value in entries if value.startswith(f"{MODE}=")] == [DEFAULT]


def test_external_voice_receives_no_internal_wire_mode():
    config = YAML(typ="safe").load(
        (ROOT / "deploy/compose/docker-compose.external-voice.yml").read_text()
    )
    for service in config["services"].values():
        assert not any(
            value.startswith(f"{MODE}=") for value in service.get("environment", [])
        )
