import asyncio

import pytest

from bawthub import service_discovery as sd


def _patch(monkeypatch: pytest.MonkeyPatch, url: str) -> list[str]:
    resolved: list[str] = []

    async def resolve(hostname: str) -> list[str]:
        resolved.append(hostname)
        return ["10.0.0.5"]

    monkeypatch.setitem(sd.SERVICES, "stt", url)
    monkeypatch.setattr(sd, "_resolve", resolve)
    return resolved


def test_tls_url_without_port_is_kept_by_hostname(monkeypatch: pytest.MonkeyPatch):
    resolved = _patch(monkeypatch, "https://stt.example.com")
    assert asyncio.run(sd.get_instances("stt")) == ["https://stt.example.com"]
    assert resolved == []


def test_wss_url_keeps_hostname(monkeypatch: pytest.MonkeyPatch):
    _patch(monkeypatch, "wss://stt.example.com:8443")
    assert asyncio.run(sd.get_instances("stt")) == ["wss://stt.example.com:8443"]


def test_plain_url_substitutes_ip(monkeypatch: pytest.MonkeyPatch):
    resolved = _patch(monkeypatch, "ws://stt:8080")
    assert asyncio.run(sd.get_instances("stt")) == ["ws://10.0.0.5:8080"]
    assert resolved == ["stt"]


def test_plain_url_without_port(monkeypatch: pytest.MonkeyPatch):
    _patch(monkeypatch, "http://stt")
    assert asyncio.run(sd.get_instances("stt")) == ["http://10.0.0.5"]
