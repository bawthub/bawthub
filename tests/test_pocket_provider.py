import asyncio
import json
import re
from collections.abc import Callable, Iterator
from typing import Any, cast

import httpx
import numpy as np
import pytest

from bawthub.tts.base_provider import TTSAudioChunk, TTSProviderError, TTSWordTiming
from bawthub.tts.pocket_provider import PocketTTSProvider
from bawthub.tts.pocket_segments import SENTENCE_PAUSE_S, PocketTextBuffer
from bawthub.tts.registry import TTSProviderRegistry
from bawthub.tts.segmented import SegmentedTTS
from bawthub.tts.settings.models import PocketSettings, VoiceUpsert
from bawthub.tts.settings.store import MemoryRepository, TtsSettingsStore, set_store

RECEIPT = dict(
    voice_id="melina",
    source_sha256="a" * 64,
    state_sha256="b" * 64,
    model_revision="test-revision",
    source_label="approved sample",
)
HEADERS = {
    "X-Audio-Sample-Rate": "24000",
    "X-Audio-Channels": "1",
    "X-Audio-Format": "pcm_f32le",
    "X-Pocket-Model-Revision": "test-revision",
    "X-Pocket-Voice-State-Sha256": "b" * 64,
}


@pytest.fixture
def store() -> Iterator[TtsSettingsStore]:
    value = TtsSettingsStore(MemoryRepository())
    set_store(value)
    value.put_voice(
        "pocket", "pocket:melina", VoiceUpsert(name="Melina", config=RECEIPT)
    )
    yield value
    set_store(None)


class NamedProvider(PocketTTSProvider):
    """Test another provider identity without patching an abstract property."""

    def __init__(self, name: str, **kwargs: Any):
        super().__init__(**kwargs)
        self._name = name

    @property
    def provider_name(self) -> str:
        return self._name


async def wait_for(ready: Callable[[], Any]) -> None:
    async with asyncio.timeout(2):
        while not ready():
            await asyncio.sleep(0.005)


def provider(
    handler: Callable[[httpx.Request], httpx.Response], *, name: str = "pocket"
) -> PocketTTSProvider:
    return NamedProvider(
        name,
        settings=PocketSettings(enabled=True, flush_after_ms=50),
        voice="pocket:melina",
        paced=False,
        transport=httpx.MockTransport(handler),
    )


def pieces(text: str, **kwargs: Any) -> list[str]:
    buffer = PocketTextBuffer(**kwargs)
    buffer.add(text)
    out = []
    while piece := buffer.pop(final=True):
        out.append(piece)
    assert "".join(out) == text
    return out


def test_fragment_boundaries_and_eos():
    buffer = PocketTextBuffer()
    buffer.add("Hel")
    assert buffer.pop(timed=True) is None
    buffer.add("lo friend. ")
    assert buffer.pop() == "Hello friend. "
    buffer.add("A short reply")
    assert buffer.pop(final=True) == "A short reply"
    assert buffer.pop(final=True) is None


REPORTED = "Yes, Byte's on it, and this one looks like a new version of it."


def test_a_sentence_is_never_split_between_words_while_it_is_written():
    # "...and this one looks" / "like a new version of it." was heard as two.
    assert pieces(REPORTED) == [REPORTED]
    buffer = PocketTextBuffer()
    heard = []
    for word in REPORTED.split(" "):
        buffer.add(word + " ")
        if piece := buffer.pop(timed=True):
            heard.append(piece)
    assert heard == [
        "Yes, Byte's on it, ",
        "and this one looks like a new version of it. ",
    ]
    buffer.add("No comma in these words ")
    assert buffer.pop(timed=True) is None


def test_long_sentences_split_at_commas_or_stay_whole():
    listed = (
        "The release goes out tonight, and once it is live I will rebase both "
        "branches, rerun the focused tests, hand the two commits over for merging, "
        "and then check the settings page on a phone, so you have nothing to do."
    )
    split = pieces(listed)
    assert len(split) == 2 and split[0].endswith("for merging, ")
    plain = "somebody wrote this without any pause " * 8 + "at all."
    assert len(plain) > 160 and pieces(plain) == [plain]


def test_short_sentences_share_a_request():
    text = "Good morning. How are you? " + "This one is much longer. " * 7
    split = pieces(text)
    assert split[0].startswith("Good morning. How are you? This")
    assert all(len(p) <= 180 and p.rstrip().endswith(".") for p in split)


@pytest.mark.parametrize(
    "text", ["Ask Dr. ", "Use it, e.g. ", "1. ", "Done. 2. ", "It is at v0."]
)
def test_a_full_stop_inside_a_sentence_does_not_end_it(text: str):
    buffer = PocketTextBuffer()
    buffer.add(text)
    assert buffer.pop(timed=True) in (None, "Done. ")


def test_text_with_no_break_is_cut_only_past_the_request_limit():
    split = pieces("hello world " * 100)
    assert all(400 < len(p) <= 500 for p in split[:-1])
    with pytest.raises(ValueError):
        PocketTextBuffer().add("x" * 16001)


def test_oversized_token_rejected_without_splitting():
    buffer = PocketTextBuffer()
    buffer.add("x" * 1600 + " ")
    with pytest.raises(ValueError, match="unbroken token"):
        buffer.pop(timed=True)


def test_eos_does_not_split_long_words():
    buffer = PocketTextBuffer()
    buffer.add("a" * 450 + " " + "b" * 100)
    assert buffer.pop(final=True) == "a" * 450 + " "
    assert buffer.pop(final=True) == "b" * 100


@pytest.mark.asyncio
async def test_stream_audio_and_transcript_without_gpu_claim(store: TtsSettingsStore):
    from bawthub.voice_sessions import voice_sessions

    initial = voice_sessions.status()
    requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(
            200, headers=HEADERS, content=np.full(24000, 0.05, dtype="<f4").tobytes()
        )

    session = provider(handler)
    async with session:
        await session.send("Hey friend.")
        await session.send_eos()
        messages = [m async for m in session]
    audio = [m for m in messages if isinstance(m, TTSAudioChunk)]
    words = [m for m in messages if isinstance(m, TTSWordTiming)]
    assert sum(len(m.pcm) for m in audio) == 24000
    assert "".join(w.text for w in words) == "Hey friend. "
    assert requests == [{"voice_id": "melina", "text": "Hey friend."}]
    assert voice_sessions.status() == initial


@pytest.mark.asyncio
async def test_numbers_are_spoken_as_words_but_timed_as_written(
    store: TtsSettingsStore,
):
    requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content)["text"])
        return httpx.Response(
            200, headers=HEADERS, content=np.full(72000, 0.05, dtype="<f4").tobytes()
        )

    async with provider(handler) as session:
        await session.send("Granite 4.2 costs $3.50.")
        await session.send_eos()
        words = [m async for m in session if isinstance(m, TTSWordTiming)]
    assert requests == ["Granite four point two costs three dollars and fifty cents."]
    assert "".join(w.text for w in words) == "Granite 4.2 costs $3.50. "
    # The time a word gets follows how long it takes to say.
    lengths = {w.text.strip(): w.stop_s - w.start_s for w in words}
    assert lengths["4.2"] > lengths["costs"]


@pytest.mark.asyncio
async def test_each_pocket_worker_segment_drops_only_its_two_ms_startup_tick(
    store: TtsSettingsStore,
):
    # The pinned Pocket model emits the same isolated first-2ms impulse for
    # unrelated clones. A long leading silence makes it audible as a click in
    # chat, and every new /v1/synthesize segment starts with a fresh impulse.
    # Each also ends in silence: a join keeps a natural pause, not all of it.
    segment = np.full(6240, 0.0001, dtype="<f4")
    segment[:48] = np.linspace(0.001, 0.008, 48, dtype="<f4")
    segment[4800:] = 0.4  # genuine speech must survive untouched
    segment = np.concatenate([segment, np.zeros(12000, dtype="<f4")])
    payload = segment.tobytes()
    requests: list[str] = []

    class FragmentedStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            # The first two milliseconds may cross HTTP read boundaries.
            for start in range(0, len(payload), 113):
                yield payload[start : start + 113]

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content)["text"])
        return httpx.Response(200, headers=HEADERS, stream=FragmentedStream())

    session = provider(handler)
    async with session:
        await session.send("Good morning. ")
        await wait_for(lambda: requests)
        await session.send("The trail is quiet today.")
        await session.send_eos()
        messages = [message async for message in session]
    actual = np.concatenate(
        [
            np.asarray(message.pcm, dtype=np.float32)
            for message in messages
            if isinstance(message, TTSAudioChunk)
        ]
    )
    assert requests == ["Good morning.", "The trail is quiet today."]
    speech = np.flatnonzero(actual > 0.3)
    np.testing.assert_array_equal(actual[speech], np.float32(0.4))
    assert len(speech) == 2 * 1440
    assert speech[0] == 960  # 40 ms before the first word, not the whole lead
    pauses = np.diff(speech)
    assert pauses[pauses > 1].tolist() == [round(SENTENCE_PAUSE_S * 24000) + 1]
    assert np.abs(np.delete(actual, speech)).max() < 0.005
    assert session.received_samples == len(actual)


@pytest.mark.asyncio
async def test_finite_decoder_overshoot_clipped_without_dropping_audio_or_changing_gain(
    store: TtsSettingsStore,
):
    # Real Pocket 3.3.0 "Good morning." output peaked at +1.059105;
    # the decoder does not promise normalized floats. Include both signs and
    # smaller overshoots that the old 1.01 guard leaked downstream unchanged.
    pcm = np.tile(
        np.array(
            [
                -1.059105,
                -1.005,
                -1.0,
                -0.776494,
                -0.05,
                0.0,
                0.05,
                0.694,
                1.0,
                1.005,
                1.059105,
            ],
            dtype="<f4",
        ),
        400,
    )
    payload = pcm.tobytes()

    class FragmentedStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            # Deliberately split float samples at HTTP boundaries and span
            # multiple adapter output chunks, preserving every sample.
            for start in range(0, len(payload), 777):
                yield payload[start : start + 777]

    session = provider(
        lambda _: httpx.Response(200, headers=HEADERS, stream=FragmentedStream())
    )
    async with session:
        await session.send("Good morning.")
        await session.send_eos()
        messages = [message async for message in session]
    audio = [message for message in messages if isinstance(message, TTSAudioChunk)]
    actual = np.concatenate(
        [np.array(message.pcm, dtype=np.float32) for message in audio]
    )
    assert all(message.sample_rate == 24000 for message in audio)
    assert session.received_samples == len(pcm) == len(actual)
    expected = np.clip(pcm, -1.0, 1.0)
    expected[:48] = 0  # per-worker-utterance Pocket pre-roll is not speech
    np.testing.assert_array_equal(actual, expected)
    in_range = np.abs(pcm[48:]) <= 1.0
    np.testing.assert_array_equal(actual[48:][in_range], pcm[48:][in_range])
    assert (
        "".join(
            message.text for message in messages if isinstance(message, TTSWordTiming)
        )
        == "Good morning. "
    )


@pytest.mark.asyncio
async def test_slow_text_is_spoken_at_a_comma_and_waits_while_speech_plays(
    store: TtsSettingsStore,
):
    requests: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content)["text"])
        return httpx.Response(
            200, headers=HEADERS, content=np.full(36000, 0.05, "<f4").tobytes()
        )

    session = provider(handler)
    async with session:
        await session.send("Yes, Byte's on it, and this ")
        await wait_for(lambda: requests)
        assert requests == ["Yes, Byte's on it,"]
        # 1.5 s of speech is playing, so the next comma waits for more text.
        await session.send("one looks like new, or ")
        await asyncio.sleep(0.2)
        assert len(requests) == 1
        await session.send("nearly. ")
        await wait_for(lambda: len(requests) > 1)
        assert requests[1] == "and this one looks like new, or nearly."
        await session.send_eos()
        assert [m async for m in session]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "status,headers,data,match",
    [
        (429, HEADERS, b"", "busy"),
        (500, HEADERS, b"", "answered 500"),
        (200, {}, b"", "format"),
        (
            200,
            HEADERS | {"X-Pocket-Model-Revision": "other"},
            b"",
            "Choose another voice",
        ),
        (
            200,
            HEADERS | {"X-Pocket-Voice-State-Sha256": "c" * 64},
            b"",
            "Choose another voice",
        ),
        (200, HEADERS, b"x", "truncated"),
        (200, HEADERS, b"", "no audio"),
        (200, HEADERS, np.array([float("nan")], dtype="<f4").tobytes(), "invalid PCM"),
        (200, HEADERS, np.array([float("inf")], dtype="<f4").tobytes(), "invalid PCM"),
        (200, HEADERS, np.array([float("-inf")], dtype="<f4").tobytes(), "invalid PCM"),
    ],
)
async def test_worker_errors_surface(
    store: TtsSettingsStore,
    status: int,
    headers: dict[str, str],
    data: bytes,
    match: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    monkeypatch.setattr("bawthub.tts.pocket_provider.POCKET_BUSY_WAIT_S", 0.0)
    session = provider(lambda _: httpx.Response(status, headers=headers, content=data))
    async with session:
        await session.send("Hi.")
        await session.send_eos()
        with pytest.raises(TTSProviderError) as failure:
            _ = [m async for m in session]
    # The log says what broke; the person reads what to do about it.
    assert match in caplog.text
    assert re.search("[Tt]ry again|[Cc]hoose another voice", str(failure.value))
    assert "Pocket" not in str(failure.value)


@pytest.mark.asyncio
async def test_reissued_receipt_is_adopted_once_and_speaks(store: TtsSettingsStore):
    # TASK-2894: a cloning-mode switch re-registers the voice under a new model
    # revision and state. The stored receipt is refreshed from the worker's
    # catalog and the phrase is spoken, with no manual re-registration.
    reissued = RECEIPT | {
        "model_revision": "cloning-revision",
        "state_sha256": "d" * 64,
    }
    worker_headers = HEADERS | {
        "X-Pocket-Model-Revision": "cloning-revision",
        "X-Pocket-Voice-State-Sha256": "d" * 64,
    }
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path == "/v1/voices":
            return httpx.Response(
                200,
                json={
                    "voices": [reissued | {"available": True, "pocket_version": "x"}]
                },
            )
        return httpx.Response(
            200,
            headers=worker_headers,
            content=np.full(2400, 0.05, dtype="<f4").tobytes(),
        )

    session = provider(handler)
    async with session:
        await session.send("Hi.")
        await session.send_eos()
        messages = [m async for m in session]
    assert sum(len(m.pcm) for m in messages if isinstance(m, TTSAudioChunk)) == 2400
    assert calls == ["/v1/synthesize", "/v1/voices", "/v1/synthesize"]
    row = store.voice("pocket", "pocket:melina")
    assert row is not None and row.config == reissued and row.name == "Melina"


@pytest.mark.asyncio
async def test_voice_missing_from_current_mode_is_reported_not_substituted(
    store: TtsSettingsStore,
):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/voices":
            return httpx.Response(200, json={"voices": []})
        return httpx.Response(
            200, headers=HEADERS | {"X-Pocket-Model-Revision": "other"}, content=b""
        )

    session = provider(handler)
    async with session:
        await session.send("Hi.")
        await session.send_eos()
        with pytest.raises(RuntimeError, match="available. Choose another voice"):
            _ = [m async for m in session]
    row = store.voice("pocket", "pocket:melina")
    assert row is not None and row.config == RECEIPT


@pytest.mark.asyncio
async def test_partial_transport_failure_is_actionable_not_success(
    store: TtsSettingsStore,
):
    class BrokenStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield np.full(480, 0.05, dtype="<f4").tobytes()
            raise httpx.RemoteProtocolError("private transport detail")

    session = provider(
        lambda _: httpx.Response(200, headers=HEADERS, stream=BrokenStream())
    )
    async with session:
        await session.send("Hello.")
        await session.send_eos()
        iterator = aiter(session)
        assert isinstance(await anext(iterator), TTSAudioChunk)
        with pytest.raises(
            TTSProviderError, match="Try again or choose another voice"
        ) as failure:
            await anext(iterator)
        assert "private transport detail" not in str(failure.value)


@pytest.mark.asyncio
async def test_fast_long_reply_accepts_more_than_128_fragments(store: TtsSettingsStore):
    session = provider(
        lambda _: httpx.Response(
            200, headers=HEADERS, content=np.zeros(240, dtype="<f4").tobytes()
        )
    )
    async with session:
        for _ in range(300):
            await session.send("word ")
        await session.send_eos()
        assert [m async for m in session]


@pytest.mark.asyncio
async def test_disconnect_cancels_worker_and_clears_audio(store: TtsSettingsStore):
    closed = asyncio.Event()
    entered = asyncio.Event()

    class Stream(httpx.AsyncByteStream):
        async def __aiter__(self):
            entered.set()
            yield np.zeros(240, dtype="<f4").tobytes()
            await asyncio.Event().wait()

        async def aclose(self):
            closed.set()

    session = provider(lambda _: httpx.Response(200, headers=HEADERS, stream=Stream()))
    await session.__aenter__()
    await session.send("Hello.")
    await asyncio.wait_for(entered.wait(), 1)
    await asyncio.wait_for(session.__aexit__(None, None, None), 1)
    assert closed.is_set()
    worker = cast(asyncio.Task[None], vars(session)["_worker"])
    assert worker.done()
    assert [m async for m in session] == []
    await session.__aexit__(None, None, None)


@pytest.mark.asyncio
async def test_explicit_clone_does_not_fallback_or_become_fallback(
    store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch
):
    pocket = provider(lambda _: httpx.Response(503))
    other = provider(
        lambda _: httpx.Response(
            200, json={"model_ready": True, "cloning_available": True}
        ),
        name="other",
    )
    other.exact_voice_required = False
    monkeypatch.setattr(other, "owns_voice", lambda voice_id: False)
    registry = TTSProviderRegistry([other, pocket])
    assert await registry.select_template("pocket:deleted") is None
    assert await registry.select_template("pocket:melina", strict=True) is None
    # Pocket isn't implicitly used for an unhealthy non-clone voice.
    monkeypatch.setattr(
        other, "_probe_availability", lambda: asyncio.sleep(0, result=False)
    )
    monkeypatch.setattr(
        pocket, "_probe_availability", lambda: asyncio.sleep(0, result=True)
    )
    registry = TTSProviderRegistry([other, pocket])
    assert await registry.select_template("some-other-voice") is None


@pytest.mark.asyncio
async def test_clone_namespace_survives_missing_optional_provider(
    store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch
):
    other = provider(
        lambda _: httpx.Response(
            200, json={"model_ready": True, "cloning_available": True}
        ),
        name="moshi",
    )
    other.exact_voice_required = False
    monkeypatch.setattr(other, "owns_voice", lambda voice_id: False)
    registry = TTSProviderRegistry([other])
    assert await registry.select_template("ordinary-voice") is other
    assert await registry.select_template("pocket:melina") is None
    assert await registry.select_template("pocket:melina", strict=True) is None


@pytest.mark.asyncio
async def test_disabled_or_unknown_voice_fails_closed(store: TtsSettingsStore):
    session = provider(lambda _: httpx.Response(200))
    store.delete_voice("pocket", "pocket:melina")
    registry = TTSProviderRegistry([session])
    assert await registry.select_template("pocket:melina") is None
    with pytest.raises(RuntimeError, match="This voice isn't available"):
        await session.__aenter__()
    disabled = PocketTTSProvider()
    assert not await disabled.probe_availability()
    assert disabled.describe_status().extras["requires_gpu"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("health", "ready", "cloning"),
    [
        (
            {"model_ready": True, "cloning_available": True, "preset_available": False},
            True,
            True,
        ),
        (
            {"model_ready": True, "cloning_available": False, "preset_available": True},
            True,
            False,
        ),
        ({"model_ready": False, "cloning_available": True}, False, False),
    ],
)
async def test_status_reports_whether_pocket_can_copy_a_voice(
    store: TtsSettingsStore, health: dict, ready: bool, cloning: bool
):
    """TASK-2658: a preset-only worker speaks but must not be offered for cloning."""
    pocket = provider(lambda _: httpx.Response(200, json=health))
    assert await pocket.probe_availability() is ready
    assert pocket.describe_status().extras["cloning"] is cloning
    unreachable = provider(lambda _: httpx.Response(503))
    assert not await unreachable.probe_availability()
    assert unreachable.describe_status().extras["cloning"] is False


def test_settings_and_namespace_validation(store: TtsSettingsStore):
    assert not PocketSettings().enabled
    for url in [
        "file:///tmp/x",
        "http://user:password@worker",
        "http://worker?token=secret",
        "http://10.0.0.1:8091",  # TASK-2373: unlisted host
    ]:
        with pytest.raises(ValueError):
            PocketSettings(service_url=url)
    with pytest.raises(ValueError, match="catalog ID"):
        store.put_voice("pocket", "melina", VoiceUpsert(config=RECEIPT))
    with pytest.raises(ValueError, match="reserved"):
        store.put_voice("grok", "pocket:fake", VoiceUpsert())


@pytest.mark.asyncio
async def test_busy_worker_is_queued_not_failed(
    store: TtsSettingsStore, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr("bawthub.tts.pocket_provider.POCKET_BUSY_RETRY_S", 0.0)
    calls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls < 3:
            return httpx.Response(429, headers={"Retry-After": "1"})
        return httpx.Response(
            200, headers=HEADERS, content=np.zeros(240, dtype="<f4").tobytes()
        )

    session = provider(handler)
    async with session:
        await session.send("Hi.")
        await session.send_eos()
        messages = [m async for m in session]
    assert calls == 3
    assert any(isinstance(m, TTSAudioChunk) for m in messages)


@pytest.mark.asyncio
async def test_a_later_part_of_a_reply_waits_for_the_part_before_it(
    store: TtsSettingsStore,
):
    # TASK-4374: a reply that paused mid-writing had its second part made
    # between two pieces of the first, which fell silent and then failed.
    order: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        order.append(json.loads(request.content)["text"].split()[0])
        return httpx.Response(
            200, headers=HEADERS, content=np.full(4800, 0.05, "<f4").tobytes()
        )

    async def open_next() -> PocketTTSProvider:
        session = provider(answer)
        await session.__aenter__()
        return session

    async with SegmentedTTS(None, open_next, fail_fast=True) as reply:
        await reply.send("First " + "word " * 30 + "end. Second " + "word " * 30)
        await reply.end_segment()
        await reply.send("Third part.")
        await reply.send_eos()
        assert [m async for m in reply]
    assert order == ["First", "Second", "Third"]


@pytest.mark.asyncio
async def test_unplayed_speech_never_holds_the_worker_mid_request(
    store: TtsSettingsStore,
):
    # The worker gives up on a listener that stops reading for five seconds.
    finished: list[int] = []

    class Long(httpx.AsyncByteStream):
        async def __aiter__(self):
            for _ in range(200):  # 16 s of speech
                yield np.full(1920, 0.05, dtype="<f4").tobytes()
            finished.append(1)

    session = provider(lambda _: httpx.Response(200, headers=HEADERS, stream=Long()))
    async with session:
        await session.send("First " + "word " * 30 + "end. Second " + "word " * 30)
        await session.send_eos()
        await wait_for(lambda: finished)
        await asyncio.sleep(0.05)
        assert len(finished) == 1  # the next request waits until this is played
        assert [m async for m in session]
    assert len(finished) == 2
