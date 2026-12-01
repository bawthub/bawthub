"""TASK-1476: the voice backend reads integration credentials from llm-bawt's
internal connection route. Only "not configured" may fall back to legacy env;
every other outcome fails closed, and no secret value reaches a log or error."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest

from bawthub import connections as conn_mod
from bawthub.connections import (
    CACHE_TTL_SEC,
    RETRY_INTERVAL_SEC,
    Connection,
    ConnectionClient,
    ConnectionKey,
    ConnectionSource,
    ConnectionUnavailable,
    ServiceTokenError,
    boot_credentials,
    note_legacy_env,
    read_service_token,
    refresh_credentials,
    reset_legacy_env_warnings,
    resolve,
)

TOKEN = "t" * 40
SECRET = "super-secret-api-key-value"


class FakeRoute:
    def __init__(self, handler: Handler) -> None:
        self.handler = handler
        self.calls: list[tuple[str, dict[str, str]]] = []

    def __call__(self, url: str, headers: dict[str, str]) -> httpx.Response:
        self.calls.append((url, headers))
        return self.handler(url)


Handler = Callable[[str], httpx.Response]


def respond(status: int, body: object) -> httpx.Response:
    return httpx.Response(status, json=body)


def connected(
    meta: dict[str, str] | None = None, secret: dict[str, str] | None = None
) -> Handler:
    return lambda _url: respond(
        200,
        {
            "kind": "provider",
            "id": "xai",
            "status": "connected",
            "meta": meta or {},
            "secret": secret if secret is not None else {"api_key": SECRET},
        },
    )


def client_for(
    handler: Handler,
    *,
    now: Callable[[], float] = lambda: 0.0,
    token: Callable[[], str | None] = lambda: TOKEN,
) -> tuple[ConnectionClient, FakeRoute]:
    route = FakeRoute(handler)
    return ConnectionClient(
        get=route, base_url=lambda: "http://llm/", token=token, now=now
    ), route


@pytest.fixture(autouse=True)
def fresh_env_warnings() -> Iterator[None]:
    reset_legacy_env_warnings()
    yield
    reset_legacy_env_warnings()


# ---------------------------------------------------------------------------
# Service token
# ---------------------------------------------------------------------------


def test_service_token_file_wins_and_is_trimmed(tmp_path: Path):
    path = tmp_path / "token"
    path.write_text(f"  {TOKEN}\n")
    env = {"BAWTHUB_SERVICE_TOKEN_FILE": str(path), "BAWTHUB_SERVICE_TOKEN": "x" * 40}
    assert read_service_token(env) == TOKEN


def test_service_token_absent_is_none_and_bad_config_raises(tmp_path: Path):
    assert read_service_token({}) is None
    assert read_service_token({"BAWTHUB_SERVICE_TOKEN": "  "}) is None
    with pytest.raises(ServiceTokenError):
        read_service_token({"BAWTHUB_SERVICE_TOKEN": "short"})
    with pytest.raises(ServiceTokenError):
        read_service_token({"BAWTHUB_SERVICE_TOKEN_FILE": str(tmp_path / "missing")})
    empty = tmp_path / "empty"
    empty.write_text("\n")
    with pytest.raises(ServiceTokenError):
        read_service_token({"BAWTHUB_SERVICE_TOKEN_FILE": str(empty)})


# ---------------------------------------------------------------------------
# Route contract
# ---------------------------------------------------------------------------


def test_200_returns_meta_and_secret_with_bearer_and_no_store():
    client, route = client_for(connected(meta={"region": "r"}))
    assert client.get("provider/xai") == Connection(
        meta={"region": "r"}, secret={"api_key": SECRET}
    )
    url, headers = route.calls[0]
    assert url == "http://llm/v1/internal/connections/provider/xai"
    assert headers["Authorization"] == f"Bearer {TOKEN}"
    assert headers["Cache-Control"] == "no-store"


def test_results_are_cached_for_the_ttl():
    now = [0.0]
    client, route = client_for(connected(), now=lambda: now[0])
    client.get("provider/xai")
    now[0] = CACHE_TTL_SEC - 1
    client.get("provider/xai")
    assert len(route.calls) == 1
    now[0] = CACHE_TTL_SEC
    client.get("provider/xai")
    assert len(route.calls) == 2


def test_404_is_none_and_cached():
    client, route = client_for(lambda _u: respond(404, {"detail": "not_configured"}))
    assert client.get("integration/home-assistant") is None
    assert client.get("integration/home-assistant") is None
    assert len(route.calls) == 1


@pytest.mark.parametrize(
    ("status", "body", "reason"),
    [
        (409, {"detail": "not_connected"}, "not_connected"),
        (503, {"detail": "unreadable"}, "unreadable"),
        (503, {"detail": "store_unavailable"}, "store_unavailable"),
        (401, {"detail": "unauthorized"}, "unauthorized"),
        (500, {}, "unexpected_status"),
    ],
)
def test_failures_raise_connection_unavailable(
    status: int, body: dict[str, str], reason: str
) -> None:
    client, _ = client_for(lambda _u: respond(status, body))
    with pytest.raises(ConnectionUnavailable) as info:
        client.get("provider/xai")
    assert info.value.reason == reason


@pytest.mark.parametrize(
    ("status", "detail"), [(409, "not_connected"), (503, "unreadable")]
)
def test_409_and_503_never_read_env(status: int, detail: str) -> None:
    client, _ = client_for(lambda _u: respond(status, {"detail": detail}))
    env_read = []
    with pytest.raises(ConnectionUnavailable):
        resolve(
            "provider/xai",
            client=client,
            from_connection=lambda c: "conn",
            from_env=lambda: env_read.append(1) or "env",
        )
    assert env_read == []


def test_404_resolves_through_env_and_200_does_not():
    missing, _ = client_for(lambda _u: respond(404, {"detail": "not_configured"}))
    assert (
        resolve(
            "provider/xai",
            client=missing,
            from_connection=lambda c: "conn",
            from_env=lambda: "env",
        )
        == "env"
    )
    present, _ = client_for(connected())

    def no_env():
        raise AssertionError("env must not be read")

    assert (
        resolve(
            "provider/xai",
            client=present,
            from_connection=lambda c: "conn",
            from_env=no_env,
        )
        == "conn"
    )


@pytest.mark.parametrize(
    "body",
    [
        {"status": "error", "meta": {}, "secret": {}},
        {"status": "connected", "meta": {"url": 1}, "secret": {}},
        {"status": "connected", "meta": {}, "secret": ["x"]},
    ],
)
def test_non_connected_or_non_string_fields_are_malformed(body: dict[str, Any]) -> None:
    client, _ = client_for(lambda _u: respond(200, body))
    with pytest.raises(ConnectionUnavailable, match="malformed"):
        client.get("provider/xai")


def test_no_token_is_not_configured_without_a_request(caplog: pytest.LogCaptureFixture):
    client, route = client_for(connected(), token=lambda: None)
    with caplog.at_level(logging.WARNING):
        assert client.get("provider/xai") is None
        assert client.get("integration/unraid") is None
    assert route.calls == []
    assert sum("no service token" in r.getMessage() for r in caplog.records) == 1


def test_invalid_token_is_token_invalid_not_fallback():
    def bad_token():
        raise ServiceTokenError("the service token must be at least 32 characters")

    client, _ = client_for(connected(), token=bad_token)
    with pytest.raises(ConnectionUnavailable) as info:
        client.get("provider/xai")
    assert info.value.reason == "token_invalid"


def test_network_error_is_unreachable_and_throttled():
    now = [0.0]
    down = [True]

    def handler(_url: str) -> httpx.Response:
        if down[0]:
            raise httpx.ConnectError("refused")
        return connected()(_url)

    client, route = client_for(handler, now=lambda: now[0])
    with pytest.raises(ConnectionUnavailable, match="unreachable"):
        client.get("provider/xai")
    down[0] = False
    now[0] = RETRY_INTERVAL_SEC - 1
    with pytest.raises(ConnectionUnavailable, match="unreachable"):
        client.get("provider/xai")
    assert len(route.calls) == 1
    now[0] = RETRY_INTERVAL_SEC
    assert client.get("provider/xai") is not None
    assert len(route.calls) == 2


@pytest.mark.parametrize(
    "handler",
    [
        lambda _u: respond(
            200,
            {"status": "connected", "meta": {"url": SECRET}, "secret": {"api_key": 7}},
        ),
        lambda _u: respond(503, {"detail": SECRET}),
        lambda _u: respond(409, {"detail": SECRET}),
    ],
)
def test_secret_values_never_reach_errors_or_logs(
    handler: Handler, caplog: pytest.LogCaptureFixture
):
    client, _ = client_for(handler)
    with caplog.at_level(logging.DEBUG), pytest.raises(ConnectionUnavailable) as info:
        client.get("provider/xai")
    assert SECRET not in str(info.value) and TOKEN not in str(info.value)
    assert SECRET not in caplog.text and TOKEN not in caplog.text


def test_note_legacy_env_names_each_var_once_never_the_value(
    caplog: pytest.LogCaptureFixture,
):
    env = {"XAI_API_KEY": SECRET, "UNSET": ""}
    with caplog.at_level(logging.WARNING):
        note_legacy_env("provider/xai", ["XAI_API_KEY", "UNSET"], env)
        note_legacy_env("provider/xai", ["XAI_API_KEY"], env)
    messages = [r.getMessage() for r in caplog.records]
    assert len(messages) == 1
    assert "XAI_API_KEY" in messages[0] and SECRET not in messages[0]


def test_boot_and_refresh_credentials_fail_closed():
    def broken():
        raise ConnectionUnavailable("provider/xai", "unreadable")

    assert boot_credentials(broken) == (True, None)
    assert boot_credentials(lambda: None) == (False, None)
    assert boot_credentials(lambda: "k") == (True, "k")
    assert asyncio.run(refresh_credentials(broken)) is None
    assert asyncio.run(refresh_credentials(lambda: "k")) == "k"


# ---------------------------------------------------------------------------
# Consumers
# ---------------------------------------------------------------------------


def _fixed(result: Connection | Exception | None) -> ConnectionSource:
    class Fixed:
        def get(self, _key: ConnectionKey) -> Connection | None:
            if isinstance(result, Exception):
                raise result
            return result

    return Fixed()


def test_grok_reads_the_xai_connection(monkeypatch: pytest.MonkeyPatch):
    from bawthub.tts.grok_provider import GrokTTSProvider

    monkeypatch.setenv("XAI_API_KEY", "env-key")
    provider = GrokTTSProvider.from_settings(
        client=_fixed(Connection(meta={}, secret={"api_key": "conn-key"}))
    )
    assert provider is not None and provider.api_key == "conn-key"


def test_grok_falls_back_to_env_only_when_not_configured(
    monkeypatch: pytest.MonkeyPatch,
):
    from bawthub.tts.grok_provider import GrokTTSProvider

    monkeypatch.delenv("XAI_API_KEY", raising=False)
    assert GrokTTSProvider.from_settings(client=_fixed(None)) is None
    monkeypatch.setenv("XAI_API_KEY", "env-key")
    provider = GrokTTSProvider.from_settings(client=_fixed(None))
    assert provider is not None and provider.api_key == "env-key"


def test_grok_registers_unavailable_and_recovers(monkeypatch: pytest.MonkeyPatch):
    from bawthub.tts.grok_provider import GrokTTSProvider

    monkeypatch.setenv("XAI_API_KEY", "env-key")
    state: dict[str, Connection | Exception | None] = {
        "result": ConnectionUnavailable("provider/xai", "store_unavailable")
    }

    class Switchable:
        def get(self, _key: ConnectionKey) -> Connection | None:
            if isinstance(state["result"], Exception):
                raise state["result"]
            return state["result"]

    provider = GrokTTSProvider.from_settings(client=Switchable())
    assert provider is not None and provider.api_key is None  # no env fallback

    async def offline(
        *_a: object, **_k: object
    ) -> httpx.Response:  # never reach xAI from tests
        raise TimeoutError

    monkeypatch.setattr(httpx.AsyncClient, "get", offline)
    state["result"] = Connection(meta={}, secret={"api_key": "conn-key"})
    asyncio.run(provider.probe_availability())
    assert provider.api_key == "conn-key"

    state["result"] = ConnectionUnavailable("provider/xai", "not_connected")
    assert asyncio.run(provider.probe_availability()) is False
    assert provider.api_key is None


def test_azure_reads_the_connection_and_requires_region_or_endpoint(
    monkeypatch: pytest.MonkeyPatch,
):
    from bawthub.tts.azure_provider import AzureTTSProvider

    for name in ("AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION", "AZURE_SPEECH_ENDPOINT"):
        monkeypatch.delenv(name, raising=False)
    provider = AzureTTSProvider.from_settings(
        client=_fixed(Connection(meta={"region": "eastus"}, secret={"key": "k"}))
    )
    assert provider is not None
    assert (provider.speech_key, provider.speech_region, provider.speech_endpoint) == (
        "k",
        "eastus",
        None,
    )

    # A connection with neither region nor endpoint is malformed: registered
    # but unavailable, never silently replaced by env.
    monkeypatch.setenv("AZURE_SPEECH_KEY", "env-key")
    monkeypatch.setenv("AZURE_SPEECH_REGION", "westus")
    broken = AzureTTSProvider.from_settings(
        client=_fixed(Connection(meta={}, secret={"key": "k"}))
    )
    assert broken is not None and broken.speech_key is None

    from_env = AzureTTSProvider.from_settings(client=_fixed(None))
    assert from_env is not None and from_env.speech_key == "env-key"
    monkeypatch.delenv("AZURE_SPEECH_KEY")
    assert AzureTTSProvider.from_settings(client=_fixed(None)) is None


def test_azure_credentials_repr_hides_the_key():
    from bawthub.tts.azure_provider import AzureCredentials

    assert SECRET not in repr(AzureCredentials(key=SECRET, region="r", endpoint=None))


def test_ha_weather_uses_connection_and_fails_closed(monkeypatch: pytest.MonkeyPatch):
    import bawthub.main_websocket as mw

    monkeypatch.setenv("HOME_ASSISTANT_URL", "http://env-ha")
    monkeypatch.setenv("HOME_ASSISTANT_TOKEN", "env-token")

    monkeypatch.setattr(
        conn_mod,
        "connections",
        _fixed(
            Connection(
                meta={"url": "http://ha.example"}, secret={"token": "conn-token"}
            )
        ),
    )
    assert mw.ha_credentials() == ("http://ha.example", "conn-token")

    monkeypatch.setattr(
        conn_mod,
        "connections",
        _fixed(ConnectionUnavailable("integration/home-assistant", "not_connected")),
    )
    assert mw.get_ha_weather() == {"error": "Home Assistant connection is unavailable"}

    monkeypatch.setattr(conn_mod, "connections", _fixed(None))
    assert mw.ha_credentials() == ("http://env-ha", "env-token")
