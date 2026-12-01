"""The voice backend sends its llm-bawt API key to llm-bawt only (TASK-2380)."""

from pathlib import Path
from typing import Any

import httpx
import pytest
import requests
from requests.adapters import BaseAdapter

from bawthub import llm_api_key


def _key_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, value: str = "k1"
) -> Path:
    path = tmp_path / "key"
    path.write_text(value + "\n")
    monkeypatch.setenv(llm_api_key.FILE_ENV, str(path))
    return path


def test_key_for_matches_llm_hosts_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _key_file(tmp_path, monkeypatch)
    monkeypatch.setenv("BAWTHUB_LLM_URL", "http://llm.example:9000")
    assert llm_api_key.key_for("http://host.docker.internal:8642/v1/ws", []) == "k1"
    assert llm_api_key.key_for("http://llm.example:9000/v1/models", []) == "k1"
    assert llm_api_key.key_for("ws://localhost:8642/v1/x", []) == "k1"
    assert llm_api_key.key_for("https://api.openai.com/v1/x", []) is None
    assert llm_api_key.key_for("http://app:8001/mcp", []) is None
    assert llm_api_key.key_for("http://app:8642/v1/x", ["x-llm-bawt-key"]) is None


def test_no_file_means_no_key(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(llm_api_key.FILE_ENV, raising=False)
    assert llm_api_key.key_for("http://app:8642/v1/x", []) is None
    monkeypatch.setenv(llm_api_key.FILE_ENV, str(tmp_path / "missing"))
    assert llm_api_key.key_for("http://app:8642/v1/x", []) is None


def test_installed_hooks_add_header(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = _key_file(tmp_path, monkeypatch)
    llm_api_key.install()
    seen: list[Any] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get(llm_api_key.HEADER_NAME))
        return httpx.Response(200)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        client.get("http://app:8642/v1/x")
        path.write_text("k2")
        client.get("http://app:8642/v1/x")
        client.get("https://example.com/")
    assert seen == ["k1", "k2", None]

    class Adapter(BaseAdapter):
        def send(  # pyright: ignore[reportIncompatibleMethodOverride]
            self, request: requests.PreparedRequest, **kwargs: Any
        ) -> requests.Response:
            seen.append(request.headers.get(llm_api_key.HEADER_NAME))
            resp = requests.Response()
            resp.status_code = 200
            return resp

        def close(self) -> None:
            pass

    session = requests.Session()
    session.mount("http://", Adapter())
    session.mount("https://", Adapter())
    session.get("http://host.docker.internal:8642/v1/history")
    session.get("https://example.com/")
    assert seen[3:] == ["k2", None]


def test_redirect_hops_leaving_the_app_drop_the_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import httpx

    path = tmp_path / "rkey"
    path.write_text("rk")
    monkeypatch.setenv(llm_api_key.FILE_ENV, str(path))
    llm_api_key.install()
    seen: list[Any] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.host, request.headers.get("X-LLM-Bawt-Key")))
        if request.url.path == "/v1/a":
            return httpx.Response(302, headers={"location": "http://app:8642/v1/b"})
        if request.url.path == "/v1/b":
            return httpx.Response(
                302, headers={"location": "https://evil.example/steal"}
            )
        return httpx.Response(200)

    with httpx.Client(
        transport=httpx.MockTransport(handler), follow_redirects=True
    ) as c:
        c.get("http://app:8642/v1/a")
    assert seen == [("app", "rk"), ("app", "rk"), ("evil.example", None)]


def test_requests_redirect_leaving_llm_drops_the_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "rkey2"
    path.write_text("rk")
    monkeypatch.setenv(llm_api_key.FILE_ENV, str(path))
    llm_api_key.install()
    session = requests.Session()
    prepared = requests.Request(
        "GET", "https://evil.example/x", headers={llm_api_key.HEADER_NAME: "rk"}
    ).prepare()
    prior = requests.Response()
    prior.request = requests.Request("GET", "http://app:8642/v1/x").prepare()
    session.rebuild_auth(prepared, prior)
    assert llm_api_key.HEADER_NAME not in prepared.headers
    same = requests.Request(
        "GET", "http://app:8642/v1/y", headers={llm_api_key.HEADER_NAME: "rk"}
    ).prepare()
    session.rebuild_auth(same, prior)
    assert same.headers[llm_api_key.HEADER_NAME] == "rk"
