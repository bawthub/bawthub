"""Moshi TTS idle sleep and wake-on-use (TASK-1678).

TtsPower runs against a scripted fake of llm-bawt's tts-power route, a fake
clock and a sleep that only advances it: no network, no real waiting.
"""

# pyright: reportPrivateUsage=false

from __future__ import annotations

import asyncio
from collections.abc import Callable, Sequence
from typing import Any

import pytest

from bawthub.tts import idle_sleep
from bawthub.tts.idle_sleep import PowerClient, TtsAsleep, TtsPower
from bawthub.tts.restart import RestartRefused, RestartUnreachable
from bawthub.voice_sessions import VoiceSessions


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.now += seconds
        await asyncio.sleep(0)


def _answer(outcome: str, owner: str | None = None) -> dict[str, Any]:
    return {"outcome": outcome, "owner": owner, "power": {"reason": None}}


class FakeRoute(PowerClient):
    """Per action: the POST answer, then GET answers (the last repeats)."""

    def __init__(self, script: dict[str, Sequence[Any]]) -> None:
        super().__init__(token=lambda: "t" * 40)
        self.script = {k: list(v) for k, v in script.items()}
        self.calls: list[tuple[str, str, str]] = []

    def _next(self, action: str) -> dict:
        answers = self.script[action]
        answer = answers.pop(0) if len(answers) > 1 else answers[0]
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def start(self, action: str, request_id: str) -> dict:  # type: ignore[override]
        self.calls.append(("POST", action, request_id))
        return self._next(action)

    async def status(self, action: str, request_id: str) -> dict:  # type: ignore[override]
        self.calls.append(("GET", action, request_id))
        return self._next(action)

    def posts(self, action: str) -> int:
        return sum(1 for m, a, _ in self.calls if m == "POST" and a == action)


def _power(
    route: FakeRoute,
    clock: Clock,
    *,
    busy: Callable[[], bool] = lambda: False,
    idle: float = 600.0,
    ready: Sequence[bool] = (True,),
    handoff: Sequence[dict | None] | None = None,
) -> TtsPower:
    """``handoff``: scripted GPU status reads (the last repeats). Without it
    the startup read is taken as already done."""
    readiness = list(ready)
    reads = list(handoff or [{"owner": "voice", "tts_power": None}])

    async def is_ready() -> bool:
        return readiness.pop(0) if len(readiness) > 1 else readiness[0]

    async def read() -> dict | None:
        return reads.pop(0) if len(reads) > 1 else reads[0]

    power = TtsPower(
        client=route,
        busy=busy,
        idle_sec=lambda: idle,
        ready=is_ready,
        clock=clock,
        sleep=clock.sleep,
        poll_s=1.0,
        ready_timeout_s=30.0,
        wait_timeout_s=60.0,
        handoff=read,
    )
    power.synced = handoff is None
    return power


# ── voice_sessions: what counts as use ─────────────────────────────────────


def test_probes_are_not_use_but_real_work_and_its_end_are():
    sessions = VoiceSessions()
    uses: list[str] = []
    sessions.set_use_listener(lambda: uses.append("use"))
    probe = sessions.begin_gpu_work(probe=True)
    assert uses == [] and not sessions.busy()
    sessions.end_gpu_work(probe)
    assert uses == []
    work = sessions.begin_gpu_work()
    assert uses == ["use"] and sessions.busy()
    sessions.end_gpu_work(work)
    assert uses == ["use", "use"] and not sessions.busy()
    # Probes still count for park(): they open Moshi sockets.
    probe = sessions.begin_gpu_work(probe=True)
    with pytest.raises(ValueError):
        sessions.park()
    sessions.end_gpu_work(probe)


def test_a_parked_voice_is_busy_so_tts_never_sleeps_under_a_video_handoff():
    sessions = VoiceSessions()
    lease = sessions.park()
    assert sessions.busy()
    sessions.unpark(lease)
    assert not sessions.busy()


# ── Sleep ──────────────────────────────────────────────────────────────────


def test_sleep_releases_to_asleep():
    async def run():
        clock = Clock()
        route = FakeRoute(
            {
                "sleep": [
                    _answer("in_progress"),
                    _answer("in_progress"),
                    _answer("released", "asleep"),
                ]
            }
        )
        power = _power(route, clock)
        assert power.maybe_sleep()
        assert power.state == "sleeping"
        assert power._sleep_task is not None
        await power._sleep_task
        assert power.state == "asleep"
        # One POST, then status reads of the same request id.
        assert route.posts("sleep") == 1
        assert len({rid for _, _, rid in route.calls}) == 1

    asyncio.run(run())


def test_no_sleep_while_busy_or_already_sleeping():
    async def run():
        route = FakeRoute({"sleep": [_answer("released", "asleep")]})
        busy = [True]
        power = _power(route, Clock(), busy=lambda: busy[0])
        assert not power.maybe_sleep()
        busy[0] = False
        assert power.maybe_sleep()
        assert not power.maybe_sleep()
        assert power._sleep_task is not None
        await power._sleep_task
        assert route.posts("sleep") == 1

    asyncio.run(run())


@pytest.mark.parametrize(
    "answer, state",
    [
        (RestartRefused("gpu_not_voice", "video owns it"), "awake"),
        (_answer("released", "voice"), "awake"),  # Never dispatched.
        (RestartRefused("tts_asleep", "already"), "asleep"),
    ],
)
def test_sleep_refusals(answer: dict[str, Any] | Exception, state: str):
    async def run():
        clock = Clock()
        power = _power(FakeRoute({"sleep": [answer]}), clock)
        power.maybe_sleep()
        assert power._sleep_task is not None
        await power._sleep_task
        assert power.state == state
        if state == "awake":
            # A refused sleep waits a full idle window before trying again.
            assert power.last_use == clock.now and power.last_error

    asyncio.run(run())


def test_unreachable_and_held_keep_polling_the_same_request():
    async def run():
        route = FakeRoute(
            {
                "sleep": [
                    RestartUnreachable("ConnectError"),
                    _answer("in_progress"),
                    _answer("held"),
                    RestartUnreachable("HTTP 503"),
                    _answer("released", "asleep"),
                ]
            }
        )
        power = _power(route, Clock())
        power.maybe_sleep()
        assert power._sleep_task is not None
        await power._sleep_task
        assert power.state == "asleep"
        assert (
            route.posts("sleep") == 2
        )  # The first POST got no answer; replayed, same id.
        assert len({rid for _, _, rid in route.calls}) == 1

    asyncio.run(run())


def test_watcher_sleeps_only_after_the_idle_window_and_never_when_off():
    async def run(idle: float, elapsed: float) -> TtsPower:
        clock = Clock()
        power = _power(
            FakeRoute({"sleep": [_answer("released", "asleep")]}), clock, idle=idle
        )
        power.last_use = clock.now - elapsed
        power.start()
        for _ in range(5):
            await asyncio.sleep(0)
        power.stop()
        if power._sleep_task:
            assert power._sleep_task is not None
            await power._sleep_task
        return power

    assert asyncio.run(run(600.0, 700.0)).state == "asleep"
    assert asyncio.run(run(0.0, 10_000.0)).state == "awake"


# ── Wake ───────────────────────────────────────────────────────────────────


def test_concurrent_uses_share_one_wake_that_waits_for_moshi():
    async def run():
        clock = Clock()
        route = FakeRoute(
            {"wake": [_answer("in_progress"), _answer("released", "voice")]}
        )
        power = _power(route, clock, ready=(False, False, True))
        power.state = "asleep"
        await asyncio.gather(
            power.ensure_awake(), power.ensure_awake(), power.ensure_awake()
        )
        assert power.state == "awake" and power.last_error is None
        assert route.posts("wake") == 1
        await power.ensure_awake()  # Awake: no route call at all.
        assert route.posts("wake") == 1

    asyncio.run(run())


def test_use_during_a_sleep_waits_for_it_then_wakes():
    async def run():
        route = FakeRoute(
            {
                "sleep": [_answer("in_progress"), _answer("released", "asleep")],
                "wake": [_answer("released", "voice")],
            }
        )
        power = _power(route, Clock())
        power.maybe_sleep()
        await power.ensure_awake()
        assert power.state == "awake"
        assert [a for m, a, _ in route.calls if m == "POST"] == ["sleep", "wake"]

    asyncio.run(run())


def test_wake_refused_as_not_asleep_means_awake():
    async def run():
        power = _power(
            FakeRoute({"wake": [RestartRefused("tts_not_asleep", "awake")]}), Clock()
        )
        power.state = "asleep"
        await power.ensure_awake()
        assert power.state == "awake"

    asyncio.run(run())


def test_failed_wake_raises_and_retries_fail_fast():
    async def run():
        clock = Clock()
        route = FakeRoute(
            {"wake": [_answer("released", "asleep")]}
        )  # Never dispatched.
        power = _power(route, clock)
        power.state = "asleep"
        with pytest.raises(TtsAsleep):
            await power.ensure_awake()
        assert power.state == "asleep"
        with pytest.raises(TtsAsleep):
            await power.ensure_awake()
        assert route.posts("wake") == 1
        clock.now += idle_sleep.WAKE_RETRY_SEC + 1
        with pytest.raises(TtsAsleep):
            await power.ensure_awake()
        assert route.posts("wake") == 2

    asyncio.run(run())


def test_waiter_times_out_but_the_wake_keeps_going():
    async def run():
        clock = Clock()
        route = FakeRoute({"wake": [_answer("in_progress")]})
        power = _power(route, clock)
        power._wait_timeout_s = (
            0.05  # Real seconds: the fake clock doesn't drive timeouts.
        )
        power.state = "asleep"
        with pytest.raises(TtsAsleep, match="still waking"):
            await power.ensure_awake()
        assert power._wake_task is not None
        assert power.state == "waking" and not power._wake_task.done()
        with pytest.raises(TtsAsleep):
            await power.ensure_awake()  # Fail fast, no second wake.
        assert route.posts("wake") == 1
        route.script["wake"] = [_answer("released", "voice")]
        assert power._wake_task is not None
        await power._wake_task
        assert power.state == "awake"

    asyncio.run(run())


def test_started_but_not_listening_reports_the_error():
    async def run():
        power = _power(
            FakeRoute({"wake": [_answer("released", "voice")]}), Clock(), ready=(False,)
        )
        power.state = "asleep"
        await power.ensure_awake()
        assert power.state == "awake" and "not listening" in (power.last_error or "")
        # Moshi came up late (e.g. after an OOM restart loop): the next probe
        # that reaches it clears the stale error so health recovers.
        power.note_listening()
        assert power.state == "awake" and power.last_error is None

    asyncio.run(run())


def test_note_listening_keeps_other_errors():
    power = _power(FakeRoute({}), Clock())
    power.last_error = "wake refused: held"
    power.note_listening()
    assert power.last_error == "wake refused: held"


def test_startup_adopts_asleep_from_the_gpu_owner():
    async def run(handoff: dict[str, Any] | None):
        power = _power(FakeRoute({}), Clock(), handoff=[None])

        async def read() -> dict[str, Any] | None:
            return handoff

        await power.sync_from_gpu(read)
        return power.state

    assert asyncio.run(run({"owner": "asleep", "tts_power": None})) == "asleep"
    assert asyncio.run(run({"owner": "voice", "tts_power": None})) == "awake"
    assert asyncio.run(run(None)) == "awake"


def test_watcher_retries_an_unreadable_startup_status_until_it_reads():
    async def run():
        clock = Clock()
        power = _power(
            FakeRoute({}),
            clock,
            handoff=[None, None, {"owner": "asleep", "tts_power": None}],
        )
        await power.sync_from_gpu()  # Startup read fails.
        assert not power.synced
        started = clock.now
        power.start()
        for _ in range(20):
            await asyncio.sleep(0)
            if power.synced:
                break
        power.stop()
        assert (power.synced, power.state) == (True, "asleep")
        assert clock.now - started == idle_sleep.SYNC_RETRY_SEC  # One retry wait.

    asyncio.run(run())


@pytest.mark.parametrize("first_read_fails", [False, True])
@pytest.mark.parametrize(
    "action,owner,final",
    [("sleep", "voice", "asleep"), ("wake", "asleep", "voice")],
)
def test_restart_resumes_the_open_power_request_without_a_new_post(
    action: str, owner: str, final: str, first_read_fails: bool
):
    """A backend restart between the POST and the releasing status read:
    the new backend polls the same request until released, then real use
    proceeds (waking again after a resumed sleep). If llm-bawt was briefly
    unreadable at startup, real use reads the status again first."""

    async def run():
        clock = Clock()
        route = FakeRoute(
            {
                action: [_answer("in_progress"), _answer("released", final)],
                "wake": [_answer("released", "voice")],
            }
            if action == "sleep"
            else {"wake": [_answer("in_progress"), _answer("released", "voice")]}
        )
        fence = {
            "owner": owner,
            "phase": f"tts_{'sleeping' if action == 'sleep' else 'waking'}",
            "tts_power": {"action": action, "request_id": "old-id"},
        }
        reads = ([None] if first_read_fails else []) + [fence]
        power = _power(route, clock, handoff=reads)

        await power.sync_from_gpu()  # The lifespan's startup read.
        if first_read_fails:
            assert (power.synced, power.state) == (False, "awake")
            assert not power.maybe_sleep()  # Unknown state never sleeps.
        else:
            assert power.state == ("sleeping" if action == "sleep" else "waking")
        await power.ensure_awake()
        assert power.state == "awake"
        resumed = [c for c in route.calls if c[1] == action and c[2] == "old-id"]
        assert resumed and all(m == "GET" for m, _, _ in resumed)
        if action == "wake":
            assert route.posts("wake") == 0
        else:
            # The resumed sleep finished first; the use then woke TTS anew.
            assert route.posts("sleep") == 0 and route.posts("wake") == 1

    asyncio.run(run())


# ── Moshi provider: probes never wake, real use does ───────────────────────


def test_moshi_probe_reports_asleep_without_a_socket_or_use(
    monkeypatch: pytest.MonkeyPatch,
):
    from bawthub.tts import moshi_provider
    from bawthub.voice_sessions import voice_sessions

    power = _power(FakeRoute({}), Clock())
    power.state = "asleep"
    monkeypatch.setattr(idle_sleep, "_power", power)

    def no_socket(*a: Any, **k: Any) -> Any:
        raise AssertionError("a probe opened a Moshi socket while asleep")

    monkeypatch.setattr(moshi_provider.websockets, "connect", no_socket)
    begun: list[bool] = []
    original = voice_sessions.begin_gpu_work
    monkeypatch.setattr(
        voice_sessions,
        "begin_gpu_work",
        lambda **k: begun.append(True) or original(**k),
    )

    provider = moshi_provider.MoshiTTSProvider.__new__(moshi_provider.MoshiTTSProvider)
    assert asyncio.run(provider._probe_availability()) is True
    assert begun == [] and power.state == "asleep"


def test_moshi_connect_wakes_first_and_maps_failure(monkeypatch: pytest.MonkeyPatch):
    from bawthub.exceptions import MissingServiceAtCapacity
    from bawthub.tts import moshi_provider
    from bawthub.voice_sessions import voice_sessions

    power = _power(FakeRoute({"wake": [_answer("released", "asleep")]}), Clock())
    power.state = "asleep"
    monkeypatch.setattr(idle_sleep, "_power", power)

    def no_socket(*a: Any, **k: Any) -> Any:
        raise AssertionError("connected before waking")

    monkeypatch.setattr(moshi_provider.websockets, "connect", no_socket)

    provider = moshi_provider.MoshiTTSProvider.__new__(moshi_provider.MoshiTTSProvider)
    provider.websocket = None
    before = voice_sessions.status()["active_gpu_work"]
    with pytest.raises(MissingServiceAtCapacity):
        asyncio.run(provider.start_up())
    # The claimed GPU work is released on failure.
    assert voice_sessions.status()["active_gpu_work"] == before


def test_moshi_probe_treats_no_free_channels_as_up(monkeypatch: pytest.MonkeyPatch):
    """TASK-3373: a full server answers the probe with an Error frame; that is
    busy, not down, so strict voice resolution must not drop the turn."""
    import msgpack

    from bawthub.tts import moshi_provider

    power = _power(FakeRoute({}), Clock())
    power.state = "awake"
    monkeypatch.setattr(idle_sleep, "_power", power)

    class Server:
        error = None
        url = "ws://tts"
        headers: dict[str, str] = {}

    class WS:
        async def recv(self, decode: bool = False) -> bytes:
            return msgpack.packb({"type": "Error", "message": "no free channels"})

        async def close(self) -> None:
            return None

    async def connect(*a: Any, **k: Any) -> WS:
        return WS()

    async def server(self: Any) -> Server:
        return Server()

    monkeypatch.setattr(moshi_provider.websockets, "connect", connect)
    monkeypatch.setattr(moshi_provider.MoshiTTSProvider, "_server", server)
    provider = moshi_provider.MoshiTTSProvider.__new__(moshi_provider.MoshiTTSProvider)

    class Q:
        def to_url_params(self) -> str:
            return ""

    provider.query = Q()  # type: ignore[assignment]
    assert asyncio.run(provider._probe_availability()) is True
