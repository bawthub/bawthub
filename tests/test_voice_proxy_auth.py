"""TASK-2235: the voice backend requires the Hono proxy credential when configured."""

from pathlib import Path

import pytest
from fastapi import FastAPI, WebSocket
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from bawthub.proxy_auth import (
    MODE_ENV,
    PROXY_TOKEN_HEADER,
    REQUIRE_ENV,
    ProxyTokenMiddleware,
    derive_proxy_token,
    main,
)

TOKEN = "t" * 40
DERIVED = derive_proxy_token(TOKEN)


def _client(env: dict[str, str]) -> TestClient:
    app = FastAPI()

    @app.get("/v1/health")
    def health():
        return {"ok": True}

    @app.get("/v1/tts/providers")
    def providers():
        return {"providers": []}

    @app.websocket("/v1/realtime")
    async def realtime(ws: WebSocket):
        await ws.accept()
        await ws.send_text("hi")
        await ws.close()

    _ = (health, providers, realtime)
    app.add_middleware(ProxyTokenMiddleware, env=env)
    return TestClient(app)


@pytest.fixture
def token_file(tmp_path: Path) -> str:
    path = tmp_path / "token"
    path.write_text(TOKEN + "\n")
    return str(path)


@pytest.fixture(params=[None, "legacy", "derived-v1"])
def auth_env(request: pytest.FixtureRequest, token_file: str):
    env = {REQUIRE_ENV: token_file}
    if request.param is not None:
        env[MODE_ENV] = request.param
    expected = DERIVED if request.param == "derived-v1" else TOKEN
    rejected = TOKEN if request.param == "derived-v1" else DERIVED
    return env, expected, rejected


def test_unset_keeps_previous_open_behavior() -> None:
    client = _client({})
    assert client.get("/v1/tts/providers").status_code == 200
    with client.websocket_connect("/v1/realtime") as ws:
        assert ws.receive_text() == "hi"


def test_http_requires_the_credential(
    auth_env: tuple[dict[str, str], str, str],
) -> None:
    env, expected, rejected = auth_env
    client = _client(env)
    assert client.get("/v1/tts/providers").status_code == 401
    assert (
        client.get(
            "/v1/tts/providers", headers={PROXY_TOKEN_HEADER: "x" * 40}
        ).status_code
        == 401
    )
    assert (
        client.get(
            "/v1/tts/providers", headers={PROXY_TOKEN_HEADER: expected}
        ).status_code
        == 200
    )
    assert (
        client.get(
            "/v1/tts/providers", headers={PROXY_TOKEN_HEADER: rejected}
        ).status_code
        == 401
    )


def test_websocket_requires_the_credential(
    auth_env: tuple[dict[str, str], str, str],
) -> None:
    env, expected, rejected = auth_env
    client = _client(env)
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/v1/realtime"):
            pass
    assert exc.value.code == 1008
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(
            "/v1/realtime", headers={PROXY_TOKEN_HEADER: rejected}
        ):
            pass
    with client.websocket_connect(
        "/v1/realtime", headers={PROXY_TOKEN_HEADER: expected}
    ) as ws:
        assert ws.receive_text() == "hi"


def test_health_is_exempt(token_file: str) -> None:
    assert _client({REQUIRE_ENV: token_file}).get("/v1/health").status_code == 200


@pytest.mark.parametrize("contents", [None, "", "short"])
def test_configured_but_unusable_fails_closed(
    tmp_path: Path, contents: str | None
) -> None:
    path = tmp_path / "token"
    if contents is not None:
        path.write_text(contents)
    client = _client({REQUIRE_ENV: str(path)})
    assert (
        client.get("/v1/tts/providers", headers={PROXY_TOKEN_HEADER: TOKEN}).status_code
        == 401
    )
    assert (
        client.get(
            "/v1/tts/providers", headers={PROXY_TOKEN_HEADER: contents or ""}
        ).status_code
        == 401
    )


def test_shared_hmac_vector() -> None:
    # Also pinned in frontend/server/lib/auth/voiceProxyToken.test.ts.
    vector = "dd8e93cebe290185616abf0205545265abc5fdbdc317e35b628c799b518aa242"
    assert derive_proxy_token("v" * 40) == vector
    assert derive_proxy_token("  " + "v" * 40 + "\n") == vector


@pytest.mark.parametrize("mode", ["", "derived", "LEGACY", " derived-v1 ", "invalid"])
def test_invalid_mode_fails_closed_on_http_and_websocket(
    token_file: str, mode: str
) -> None:
    client = _client({REQUIRE_ENV: token_file, MODE_ENV: mode})
    for token in (TOKEN, DERIVED):
        assert (
            client.get(
                "/v1/tts/providers", headers={PROXY_TOKEN_HEADER: token}
            ).status_code
            == 401
        )
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect(
                "/v1/realtime", headers={PROXY_TOKEN_HEADER: token}
            ):
                pass
        assert exc.value.code == 1008


def test_mode_is_reread_without_cross_format_fallback(token_file: str) -> None:
    env = {REQUIRE_ENV: token_file}
    client = _client(env)
    for mode, admitted, refused in (
        ("legacy", TOKEN, DERIVED),
        ("derived-v1", DERIVED, TOKEN),
        ("legacy", TOKEN, DERIVED),
    ):
        env[MODE_ENV] = mode
        assert (
            client.get(
                "/v1/tts/providers", headers={PROXY_TOKEN_HEADER: admitted}
            ).status_code
            == 200
        )
        assert (
            client.get(
                "/v1/tts/providers", headers={PROXY_TOKEN_HEADER: refused}
            ).status_code
            == 401
        )


def test_seed_rotation_is_seen_without_restart(
    auth_env: tuple[dict[str, str], str, str],
) -> None:
    env, expected, _ = auth_env
    client = _client(env)
    assert (
        client.get(
            "/v1/tts/providers", headers={PROXY_TOKEN_HEADER: expected}
        ).status_code
        == 200
    )
    Path(env[REQUIRE_ENV]).write_text("r" * 40)
    assert (
        client.get(
            "/v1/tts/providers", headers={PROXY_TOKEN_HEADER: expected}
        ).status_code
        == 401
    )
    assert (
        client.get(
            "/v1/tts/providers",
            headers={
                PROXY_TOKEN_HEADER: (
                    derive_proxy_token("r" * 40)
                    if env.get(MODE_ENV) == "derived-v1"
                    else "r" * 40
                )
            },
        ).status_code
        == 200
    )


@pytest.mark.parametrize("mode", [None, "legacy", "derived-v1", "invalid"])
def test_operator_output_never_prints_seed(
    token_file: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    mode: str | None,
) -> None:
    monkeypatch.setenv(REQUIRE_ENV, token_file)
    if mode is None:
        monkeypatch.delenv(MODE_ENV, raising=False)
    else:
        monkeypatch.setenv(MODE_ENV, mode)
    main(["--print-derived-token"])
    output = capsys.readouterr()
    assert output.out == DERIVED + "\n"
    assert TOKEN not in output.out + output.err


def test_operator_output_fails_closed_without_seed(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv(REQUIRE_ENV, raising=False)
    with pytest.raises(SystemExit) as exc:
        main(["--print-derived-token"])
    assert exc.value.code == 2
    assert capsys.readouterr().out == ""
