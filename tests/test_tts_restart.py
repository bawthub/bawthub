"""TTS admin restart goes through llm-bawt's fenced handoff route (TASK-1171).

The backend has no Docker access. These tests drive the real RestartClient
against a fake llm-bawt (httpx.MockTransport) and pin the B2 contract: only a
release ends polling early, ``uncertain`` appears only at the deadline, and
the restart is requested exactly once per operation.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Sequence
from typing import Any

import httpx
import pytest

from bawthub import main_websocket as ws
from bawthub.connections import ServiceTokenError
from bawthub.tts import restart as tts_restart

TOKEN = "t" * 40
REQUEST_ID = "op123"


def _restart(**fields: Any) -> dict[str, Any]:
    base = {
        "request_id": REQUEST_ID,
        "job_id": "job-1",
        "job_state": "running",
        "dispatched_at": "2026-10-28T00:00:00Z",
        "observed_started_at": None,
        "observed_restart_count": None,
        "reason": None,
    }
    return base | fields


def _answer(outcome: str, **fields: Any) -> httpx.Response:
    return httpx.Response(200, json={"outcome": outcome, "restart": _restart(**fields)})


class FakeLlmBawt:
    """Answers the POST, then each GET from a script (last answer repeats)."""

    def __init__(
        self,
        post: httpx.Response | Exception,
        gets: Sequence[httpx.Response | Exception],
    ):
        self.post = post
        self.gets: list[httpx.Response | Exception] = list(gets)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.method == "POST":
            answer = self.post
        else:
            answer = self.gets.pop(0) if len(self.gets) > 1 else self.gets[0]
        if isinstance(answer, Exception):
            raise answer
        return answer

    @property
    def posts(self) -> list[httpx.Request]:
        return [r for r in self.requests if r.method == "POST"]


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.now += seconds


def _run(
    fake: FakeLlmBawt,
    *,
    health: list[bool] | None = None,
    timeout_s: float = 20,
    token: Any = TOKEN,
) -> dict[str, Any]:
    clock = Clock()
    probes = iter(health if health is not None else [True, True])

    async def healthy() -> bool:
        return next(probes, False)

    def read_token() -> str | None:
        if isinstance(token, Exception):
            raise token
        return token

    operation: dict[str, Any] = {"id": REQUEST_ID, "status": "running", "logs": []}
    client = tts_restart.RestartClient(
        base_url=lambda: "http://llm.test",
        token=read_token,
        transport=httpx.MockTransport(fake),
    )
    asyncio.run(
        tts_restart.run_restart(
            operation,
            client=client,
            healthy=healthy,
            pacing=tts_restart.Pacing(
                timeout_s=timeout_s, poll_s=2, clock=clock, sleep=clock.sleep
            ),
            log=operation["logs"].append,
        )
    )
    return operation


def test_in_progress_then_released_then_healthy_completes() -> None:
    fake = FakeLlmBawt(
        _answer("in_progress", job_state="queued"),
        [
            _answer("in_progress"),
            _answer("in_progress"),
            _answer("in_progress"),
            _answer("released", job_state="succeeded"),
        ],
    )
    operation = _run(fake)
    assert operation["status"] == "completed", operation
    assert len(fake.posts) == 1
    post = fake.posts[0]
    assert str(post.url) == "http://llm.test/v1/media/local-video/handoff/tts-restart"
    assert json.loads(post.content) == {"request_id": REQUEST_ID}
    assert post.headers["authorization"] == f"Bearer {TOKEN}"
    gets = [r for r in fake.requests if r.method == "GET"]
    assert {str(r.url) for r in gets} == {
        f"http://llm.test/v1/media/local-video/handoff/tts-restart/{REQUEST_ID}"
    }


def test_held_lost_job_that_later_releases_on_evidence_completes() -> None:
    fake = FakeLlmBawt(
        _answer("in_progress"),
        [
            _answer("held", job_state="lost", reason="outcome_unproven"),
            _answer(
                "released", job_state="lost", observed_started_at="2026-10-28T00:00:05Z"
            ),
        ],
    )
    operation = _run(fake)
    assert operation["status"] == "completed", operation
    assert len(fake.posts) == 1


def test_held_until_the_deadline_is_uncertain_and_never_redispatched() -> None:
    fake = FakeLlmBawt(
        _answer("in_progress"),
        [_answer("held", job_id="job-9", job_state="lost", reason="outcome_unproven")],
    )
    operation = _run(fake, timeout_s=10)
    assert operation["status"] == "uncertain", operation
    assert (
        "job-9" in operation["message"] and "outcome_unproven" in operation["message"]
    )
    assert len(fake.posts) == 1
    assert len(fake.requests) > 3  # it kept polling until the deadline


def test_ordinary_running_restart_is_not_uncertain_before_the_deadline() -> None:
    fake = FakeLlmBawt(
        _answer("in_progress"),
        [_answer("in_progress")] * 8 + [_answer("released", job_state="succeeded")],
    )
    assert _run(fake, timeout_s=30)["status"] == "completed"


def test_preflight_refusal_release_fails() -> None:
    fake = FakeLlmBawt(
        _answer("in_progress", job_state="queued", dispatched_at=None),
        [
            _answer(
                "released",
                job_state="failed",
                dispatched_at=None,
                reason="gpu_guard_unverifiable",
            )
        ],
    )
    operation = _run(fake, health=[])
    assert operation["status"] == "failed", operation
    assert "refused before dispatch" in operation["message"]


def test_post_refusal_fails_with_its_code() -> None:
    fake = FakeLlmBawt(
        httpx.Response(
            409,
            json={
                "detail": {
                    "code": "tts_restart_in_progress",
                    "message": "another restart holds the fence",
                }
            },
        ),
        [],
    )
    operation = _run(fake, health=[])
    assert operation["status"] == "failed"
    assert "tts_restart_in_progress" in operation["message"]
    assert len(fake.requests) == 1


def test_unauthorized_fails_without_retry() -> None:
    fake = FakeLlmBawt(httpx.Response(401, json={"detail": "nope"}), [])
    operation = _run(fake, health=[])
    assert operation["status"] == "failed" and "unauthorized" in operation["message"]
    assert len(fake.requests) == 1


def test_get_503_after_in_progress_keeps_polling_then_completes() -> None:
    fake = FakeLlmBawt(
        _answer("in_progress"),
        [
            httpx.Response(503, json={"detail": "handoff unavailable"}),
            httpx.Response(503, json={"detail": "handoff unavailable"}),
            _answer("released", job_state="succeeded"),
        ],
    )
    operation = _run(fake)
    assert operation["status"] == "completed", operation
    assert len(fake.posts) == 1


def test_get_503_until_the_deadline_is_uncertain() -> None:
    fake = FakeLlmBawt(
        _answer("in_progress", job_id="job-7"),
        [httpx.Response(503, json={"detail": "handoff unavailable"})],
    )
    operation = _run(fake, timeout_s=10)
    assert operation["status"] == "uncertain", operation
    assert "job-7" in operation["message"]
    assert len(fake.posts) == 1


def test_post_503_retries_the_same_request_id() -> None:
    answers = iter([httpx.Response(503, json={"detail": "x"}), _answer("in_progress")])

    class Flaky(FakeLlmBawt):
        def __call__(self, request: httpx.Request) -> httpx.Response:
            if request.method == "POST":
                self.post = next(answers)
            return super().__call__(request)

    fake = Flaky(httpx.Response(500), [_answer("released", job_state="succeeded")])
    operation = _run(fake)
    assert operation["status"] == "completed", operation
    assert [json.loads(r.content)["request_id"] for r in fake.posts] == [
        REQUEST_ID,
        REQUEST_ID,
    ]


def test_transport_error_mid_poll_then_release_completes() -> None:
    fake = FakeLlmBawt(
        _answer("in_progress"),
        [
            httpx.ConnectError("down"),
            httpx.Response(502),
            _answer("released", job_state="succeeded"),
        ],
    )
    operation = _run(fake)
    assert operation["status"] == "completed", operation
    assert len(fake.posts) == 1
    assert any("unreachable" in line for line in operation["logs"])


def test_post_transport_error_retries_the_same_request_id() -> None:
    answers = iter([httpx.ConnectError("down"), _answer("in_progress")])

    class Flaky(FakeLlmBawt):
        def __call__(self, request: httpx.Request) -> httpx.Response:
            if request.method == "POST":
                self.post = next(answers)
            return super().__call__(request)

    fake = Flaky(httpx.Response(500), [_answer("released", job_state="succeeded")])
    operation = _run(fake)
    assert operation["status"] == "completed", operation
    assert [json.loads(r.content)["request_id"] for r in fake.posts] == [
        REQUEST_ID,
        REQUEST_ID,
    ]


def test_refused_status_read_fails() -> None:
    fake = FakeLlmBawt(
        _answer("in_progress"), [_answer("refused", job_id=None, job_state=None)]
    )
    assert _run(fake, health=[])["status"] == "failed"


def test_released_but_never_healthy_times_out() -> None:
    fake = FakeLlmBawt(_answer("released", job_state="succeeded"), [])
    operation = _run(fake, health=[True, False, True], timeout_s=10)
    assert operation["status"] == "timeout"


@pytest.mark.parametrize("token", [None, "", ServiceTokenError("unreadable")])
def test_missing_or_bad_token_fails_without_calling_llm_bawt(token: Any) -> None:
    fake = FakeLlmBawt(_answer("in_progress"), [])
    operation = _run(fake, token=token, health=[])
    assert operation["status"] == "failed"
    assert fake.requests == []


def test_capabilities_report_restart_configured_from_the_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ws, "_detect_tts_mode", lambda: ("py", "config"))
    monkeypatch.setattr(tts_restart, "read_service_token", lambda: TOKEN)
    caps = ws.tts_admin_capabilities()
    assert caps["restart_supported"] is True and caps["restart_configured"] is True
    assert (
        not {
            "restart_command_configured",
            "restart_blocked_reason",
            "legacy_restart_command_ignored",
        }
        & caps.keys()
    )

    def broken() -> str:
        raise ServiceTokenError("unreadable")

    monkeypatch.setattr(tts_restart, "read_service_token", broken)
    assert ws.tts_admin_capabilities()["restart_configured"] is False


def test_endpoint_runs_one_operation_to_completion(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeLlmBawt(_answer("released", job_state="succeeded"), [])
    real_client = tts_restart.RestartClient
    monkeypatch.setattr(ws, "_tts_restart_operations", {})
    monkeypatch.setattr(ws, "_tts_latest_restart_operation_id", None)
    monkeypatch.setattr(ws, "_check_server_status", lambda _url: True)
    monkeypatch.setattr(
        ws.tts_restart,
        "RestartClient",
        lambda: real_client(
            base_url=lambda: "http://llm.test",
            token=lambda: TOKEN,
            transport=httpx.MockTransport(fake),
        ),
    )
    monkeypatch.setenv("BAWTHUB_TTS_RESTART_POLL_SEC", "0")

    async def drive() -> dict[str, Any]:
        queued = await ws.restart_tts_service()
        await asyncio.gather(
            *(t for t in asyncio.all_tasks() if t is not asyncio.current_task())
        )
        return await ws.tts_restart_status(queued["id"])

    operation = asyncio.run(drive())
    assert operation["status"] == "completed", operation
    assert operation["finished_at"]
    assert json.loads(fake.posts[0].content) == {"request_id": operation["id"]}


def test_endpoint_marks_a_crashed_tracker_uncertain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def crash(*_a: Any, **_k: Any) -> None:
        raise RuntimeError("bug")

    monkeypatch.setattr(ws, "_tts_restart_operations", {})
    monkeypatch.setattr(ws, "_tts_latest_restart_operation_id", None)
    monkeypatch.setattr(ws.tts_restart, "run_restart", crash)

    async def drive() -> dict[str, Any]:
        queued = await ws.restart_tts_service()
        await asyncio.gather(
            *(t for t in asyncio.all_tasks() if t is not asyncio.current_task())
        )
        return await ws.tts_restart_status(queued["id"])

    operation = asyncio.run(drive())
    assert operation["status"] == "uncertain" and operation["finished_at"]
