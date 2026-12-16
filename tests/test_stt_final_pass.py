# pyright: reportPrivateUsage=false
"""TASK-3252 — a finished call utterance is re-read with the names it uses."""

import asyncio

import numpy as np
import pytest

from bawthub import stt_final_pass
from bawthub.handler import BawtHubHandler
from bawthub.transcript_cleanup import Cleanup


def test_prompt_puts_the_glossary_last() -> None:
    prompt = stt_final_pass.build_prompt(
        ["Widget", "Gizmo"], "  Want me to\n check it? "
    )
    assert prompt == "Want me to check it? Glossary: Widget, Gizmo."
    assert stt_final_pass.build_prompt([], "") == ""
    long = stt_final_pass.build_prompt(["A"], "x" * 1000)
    assert long.endswith("Glossary: A.") and len(long) < 300


def _words(*items: tuple[str, float]) -> list[dict]:
    return [{"text": t, "start": s, "end": s + 0.3} for t, s in items]


def test_select_keeps_words_near_accepted_live_words() -> None:
    words = _words(("ask", 0.6), ("Fable", 1.0), ("now", 1.4), ("bystander", 6.0))
    # Clip starts at input second 10; live words were accepted at 10.7..11.5.
    text = stt_final_pass.select_text(words, "ask babel now", 10.0, [10.7, 11.1, 11.5])
    assert text == "ask Fable now"
    # Dictation has no voice filter or word times: the alignment alone decides.
    assert stt_final_pass.select_text(words[:3], "ask babel now") == "ask Fable now"


def test_select_never_adds_words_the_live_text_lacks() -> None:
    # A bystander the voice filter rejected is an insert: it stays out.
    words = _words(("ask", 0.6), ("Fable", 1.0), ("now", 1.4), ("please", 1.7))
    assert stt_final_pass.select_text(words, "ask babel now") == "ask Fable now"
    # A rejected word right beside a corrected name can't ride in with it.
    beside = _words(("ask", 0.6), ("Fable", 1.0), ("stop", 1.2), ("now", 1.4))
    text = stt_final_pass.select_text(beside, "ask babel now", 10.0, [10.6, 11.0, 11.4])
    assert text == "ask Fable now"
    # Even when name + rejected word spells the live word closely.
    for live, name in (("claud", "Claude"), ("jonathon", "Jonathan")):
        near = _words(("ask", 0.6), (name, 1.0), ("go", 1.2), ("now", 1.4))
        text = stt_final_pass.select_text(
            near, f"ask {live} now", 10.0, [10.6, 11.0, 11.4]
        )
        assert text == f"ask {name} now"
    # A genuine split of one misheard word is still taken.
    split = _words(("start", 0.5), ("a", 0.9), ("dictation", 1.0))
    text = stt_final_pass.select_text(split, "start addiction", 0.0, [0.5, 1.0])
    assert text == "start a dictation"
    # A replacement spoken away from the accepted live words is refused.
    far = _words(("ask", 0.6), ("Fable", 4.0), ("now", 1.4))
    text = stt_final_pass.select_text(far, "ask babel now", 0.0, [0.7, 1.1, 1.5])
    assert text == "ask babel now"


def test_select_keeps_a_live_name_the_reread_spells_as_plain_words() -> None:
    # The live recognizer had the names; the re-read, without them in its
    # glossary, heard common words.
    words = _words(
        ("then", 0.5),
        ("check", 0.8),
        ("add", 1.1),
        ("garden", 1.3),
        ("on", 1.6),
        ("raid.", 1.8),
    )
    live = "then check AdGuard and Unraid."
    assert (
        stt_final_pass.select_text(words, live, 0.0, [0.5, 0.8, 1.1, 1.5, 1.8]) == live
    )
    # A re-read that spells a name of its own still replaces one.
    nyx = _words(("before", 0.5), ("Nyx", 0.9), ("looks", 1.2))
    assert stt_final_pass.select_text(nyx, "before Nix looks") == "before Nyx looks"
    # A capital at a sentence start isn't a name, so plain fixes still apply.
    plain = _words(("Fine.", 0.3), ("a", 0.6), ("dictation", 0.7), ("works", 1.0))
    assert stt_final_pass.select_text(plain, "Fine. Addiction works") == (
        "Fine. a dictation works"
    )


@pytest.mark.parametrize("source_has_times", [True, False])
def test_partial_reread_keeps_a_negation(source_has_times: bool) -> None:
    secs = [0.5, 0.8, 1.1, 1.4] if source_has_times else None
    # The re-read missed "not": the live word stays.
    words = _words(("do", 0.5), ("send", 1.1), ("it", 1.4))
    assert stt_final_pass.select_text(words, "do not send it", 0.0, secs) == (
        "do not send it"
    )
    # A replacement that drops or adds a negation is refused.
    flipped = _words(("do", 0.5), ("now", 0.8), ("send", 1.1), ("it", 1.4))
    assert stt_final_pass.select_text(flipped, "do not send it", 0.0, secs) == (
        "do not send it"
    )
    added = _words(("don't", 0.5), ("send", 0.8), ("it", 1.1))
    assert stt_final_pass.select_text(added, "do send it", 0.0, secs and secs[:3]) == (
        "do send it"
    )


@pytest.mark.parametrize(
    "words",
    [
        _words(("hi", 0.5)),  # far fewer words than the live text
        _words(*[("la", 0.5 + i * 0.05) for i in range(12)]),  # hallucinated run
    ],
)
def test_select_keeps_live_text_when_implausible(words: list[dict]) -> None:
    assert stt_final_pass.select_text(words, "a b c", 0.0, [0.5, 0.9, 1.3]) == "a b c"


@pytest.mark.parametrize("words", [[], [{"text": "x"}, {"start": "bad"}]])
def test_select_without_usable_words_is_none(words: list[dict]) -> None:
    assert stt_final_pass.select_text(words, "a b c", 0.0, [0.5, 0.9, 1.3]) is None
    # Word times that don't match the live words can't be trusted either.
    assert stt_final_pass.select_text(_words(("a", 0.5)), "a b c", 0.0, [0.5]) is None


def _handler(monkeypatch: pytest.MonkeyPatch, words: list[dict] | None):
    handler = BawtHubHandler()
    handler.chatbot.chat_history = [
        {"role": "assistant", "content": "Which model?"},
        {"role": "user", "content": "use babel"},
    ]
    handler.phase = "captured"
    handler.review_seconds = 0
    handler.turn_word_secs = [1.0, 1.4]
    handler.audio_received_sec = lambda: 3.0  # type: ignore[method-assign]
    handler.voice_filter.buffered_since = lambda: 0.0  # type: ignore[method-assign]
    handler.voice_filter.audio_between = (  # type: ignore[method-assign]
        lambda start, end: np.zeros(int((end - start) * 24000), np.float32)
    )
    sent: list[str] = []
    cleaned: list[str] = []
    prompts: list[str] = []

    async def generate() -> None:
        sent.append(handler.chatbot.chat_history[-1]["content"])
        await handler._set_phase("waiting_llm")

    async def settings() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(True, ("Fable",))

    async def transcribe(
        audio: np.ndarray, prompt: str, timeout_sec: float = 2.0
    ) -> list[dict] | None:
        prompts.append(prompt)
        assert audio.size == int((3.0 - 0.4) * 24000)
        return words

    async def clean(raw: str, recent: list, bot_id: str | None = None) -> Cleanup:
        cleaned.append(raw)
        return Cleanup(raw)

    from bawthub import handler as handler_module

    handler._generate_response = generate  # type: ignore[method-assign]
    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    monkeypatch.setattr(handler_module, "clean_transcript", clean)
    return handler, sent, cleaned, prompts


@pytest.mark.asyncio
async def test_reread_replaces_live_words_before_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The clip starts 0.6 s before the first live word (input second 0.4).
    handler, sent, cleaned, prompts = _handler(
        monkeypatch, _words(("use", 0.6), ("Fable", 1.0))
    )
    await handler._submit_or_review()
    assert cleaned == ["use Fable"]
    assert sent == ["use Fable"]
    assert prompts == ["Which model? Glossary: Fable."]


@pytest.mark.asyncio
async def test_failed_reread_keeps_live_words(monkeypatch: pytest.MonkeyPatch) -> None:
    handler, sent, cleaned, _ = _handler(monkeypatch, None)
    await handler._submit_or_review()
    assert cleaned == ["use babel"]
    assert sent == ["use babel"]


@pytest.mark.asyncio
async def test_whisper_call_provider_skips_the_reread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, sent, _, prompts = _handler(monkeypatch, _words(("x", 0.6), ("y", 1.0)))
    handler.stt_provider = "whisper"
    await handler._submit_or_review()
    assert prompts == []
    assert sent == ["use babel"]


@pytest.mark.asyncio
async def test_words_heard_during_reread_win(monkeypatch: pytest.MonkeyPatch) -> None:
    handler, sent, _, _ = _handler(monkeypatch, _words(("use", 0.6), ("Fable", 1.0)))
    release = asyncio.Event()
    original = stt_final_pass.transcribe

    async def slow(
        audio: np.ndarray, prompt: str, timeout_sec: float = 2.0
    ) -> list[dict] | None:
        await release.wait()
        return await original(audio, prompt, timeout_sec)

    monkeypatch.setattr(stt_final_pass, "transcribe", slow)
    task = asyncio.create_task(handler._submit_or_review())
    await asyncio.sleep(0)
    handler.chatbot.chat_history[-1]["content"] += " please"
    release.set()
    await task
    assert sent == []
    assert handler.chatbot.chat_history[-1]["content"] == "use babel please"


class _LiveWord:
    def __init__(self, text: str, start_time: float) -> None:
        self.text = text
        self.start_time = start_time


class _FakeSTT:
    def __init__(self, words: list[_LiveWord]) -> None:
        self.words = words
        self.pause_prediction = type("P", (), {"value": 1.0})()

    def __aiter__(self):
        async def gen():
            for w in self.words:
                yield w

        return gen()


@pytest.mark.asyncio
async def test_every_live_word_gets_a_time_when_an_event_carries_several() -> None:
    # The live recognizer can send "AdGuard and" as one event; the re-read
    # needs one time per word of the text, or it is thrown away.
    handler = BawtHubHandler()
    stt = _FakeSTT(
        [
            _LiveWord("check", 1.0),
            _LiveWord("AdGuard and", 1.4),
            _LiveWord("Unraid.", 2.0),
        ]
    )
    await handler._stt_loop(stt)  # type: ignore[arg-type]
    text = handler.chatbot.chat_history[-1]["content"]
    assert text == "check AdGuard and Unraid."
    assert len(handler.turn_word_secs) == len(text.split()) == 4


def test_discard_clears_the_turn_word_times() -> None:
    handler = BawtHubHandler()
    handler.turn_word_secs = [1.0]
    asyncio.get_event_loop().run_until_complete(handler._discard_user_turn())
    assert handler.turn_word_secs == []


@pytest.mark.asyncio
async def test_switched_off_in_settings_keeps_live_words(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, sent, _, prompts = _handler(
        monkeypatch, _words(("use", 0.6), ("Fable", 1.0))
    )

    async def off() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(False, ("Fable",))

    monkeypatch.setattr(stt_final_pass, "settings", off)
    await handler._submit_or_review()
    assert prompts == []
    assert sent == ["use babel"]


@pytest.mark.asyncio
async def test_reread_logs_live_and_final_side_by_side(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def settings() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(True, ())

    async def transcribe(
        audio: np.ndarray, prompt: str, timeout_sec: float = 2.0
    ) -> list[dict] | None:
        return _words(("use", 0.1), ("Fable", 0.4))

    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    with caplog.at_level("INFO", logger="bawthub.stt_final_pass"):
        out = await stt_final_pass.reread(
            np.zeros(24000, np.float32), "use babel", source="dictation"
        )
    assert out == "use Fable"
    assert "live='use babel' final='use Fable'" in caplog.text
    # Too long for one Whisper window: the live words stand, nothing is sent.
    assert (
        await stt_final_pass.reread(
            np.zeros(29 * 24000, np.float32), "use babel", source="dictation"
        )
        is None
    )


@pytest.mark.asyncio
async def test_service_failure_warns_once_per_streak(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    import httpx

    monkeypatch.setattr(stt_final_pass, "FINAL_URL", "http://stt-final.invalid:1")
    monkeypatch.setattr(stt_final_pass, "_failing", False)

    class Down:
        def __init__(self, *a: object, **k: object) -> None: ...
        async def __aenter__(self) -> "Down":
            return self

        async def __aexit__(self, *a: object) -> None: ...
        async def post(self, *a: object, **k: object) -> None:
            raise httpx.ConnectError("down")

    monkeypatch.setattr(stt_final_pass.httpx, "AsyncClient", Down)
    with caplog.at_level("WARNING", logger="bawthub.stt_final_pass"):
        for _ in range(3):
            assert await stt_final_pass.transcribe(np.zeros(10, np.float32), "") is None
    assert caplog.text.count("Final speech pass unavailable") == 1
