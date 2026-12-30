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


def _ahead(audio: np.ndarray, start_sec: float = 0.0) -> stt_final_pass.ReadAhead:
    def between(start: float, end: float) -> np.ndarray:
        return audio[
            round((start - start_sec) * 24000) : round((end - start_sec) * 24000)
        ]

    return stt_final_pass.ReadAhead(between, start_sec)


def _words(*items: tuple[str, float]) -> list[dict]:
    return [{"text": t, "start": s, "end": s + 0.3} for t, s in items]


def test_select_keeps_words_near_accepted_live_words() -> None:
    words = _words(("ask", 0.6), ("Fable", 1.0), ("now", 1.4), ("bystander", 6.0))
    # Clip starts at input second 10; live words were accepted at 10.7..11.5.
    text = stt_final_pass.select_text(words, "ask babel now", 10.0, [10.7, 11.1, 11.5])
    assert text == "ask Fable now"
    # Dictation has no voice filter or word times: the alignment alone decides.
    assert stt_final_pass.select_text(words[:3], "ask babel now") == "ask Fable now"


def test_dictation_restores_a_clipped_first_word() -> None:
    words = _words(("Turn", 0.3), ("on", 0.6), ("dictation", 0.9), ("now.", 1.3))
    assert (
        stt_final_pass.select_text(words, "on dictation now.")
        == "Turn on dictation now."
    )
    # Not in a call (voice filter), not late in the clip, not three words.
    assert (
        stt_final_pass.select_text(words, "on dictation now.", 0.0, [0.6, 0.9, 1.3])
        == "on dictation now."
    )
    late = _words(("Turn", 2.0), ("on", 2.3), ("dictation", 2.6))
    assert stt_final_pass.select_text(late, "on dictation") == "on dictation"
    three = _words(("so", 0.1), ("please", 0.3), ("turn", 0.5), ("on", 0.8))
    assert stt_final_pass.select_text(three, "on") == "on"


def test_dictation_skips_an_opener_the_reread_invented() -> None:
    # Real Whisper timings: an invented opener leaves a zero-length word.
    please = [
        {"text": "Please", "start": 0.0, "end": 0.44},
        {"text": "turn", "start": 0.44, "end": 0.44},
        {"text": "on", "start": 0.44, "end": 0.6},
    ]
    assert stt_final_pass.select_text(please, "turn on") == "turn on"
    the = [
        {"text": "The", "start": 0.0, "end": 0.0},
        {"text": "Fable.", "start": 0.0, "end": 0.38},
        {"text": "Come", "start": 0.82, "end": 1.22},
    ]
    assert stt_final_pass.select_text(the, "fable. Come") == "Fable. Come"
    clipped = [
        {"text": "Turn", "start": 0.0, "end": 0.36},
        {"text": "on", "start": 0.36, "end": 0.62},
    ]
    assert stt_final_pass.select_text(clipped, "on") == "Turn on"


def test_dictation_keeps_a_clipped_opener_before_a_respelled_name() -> None:
    # TASK-3331, real Whisper timings (r3252e s16_v2): "Tell Rade" aligns
    # against live "Raid," as one replacement the name guard refuses.
    tell = [
        {"text": "Tell", "start": 0.0, "end": 0.76},
        {"text": "Rade", "start": 0.76, "end": 1.12},
        {"text": "and", "start": 1.12, "end": 1.24},
        {"text": "Fable", "start": 1.24, "end": 1.56},
    ]
    text = stt_final_pass.select_text(tell, "Raid, and Fable", names=["Raid", "Fable"])
    assert text == "Tell Raid, and Fable"
    # An unrelated leading pair is still one replacement, not an opener.
    other = _words(("Please", 0.0), ("stop", 0.4), ("and", 0.9))
    assert stt_final_pass.select_text(other, "Raid, and", names=["Raid"]) == "Raid, and"
    # A split of the live first word is not an opener (review finding).
    for live, heard in (
        ("Unmute the mic", "Un mute the mic"),
        ("Uninstall it", "Un install it"),
        ("2024 was good", "20 24 was good"),
    ):
        for start in (0.0, 2.0):
            ws = [
                {"text": w, "start": start + 0.4 * k, "end": start + 0.4 * k + 0.4}
                for k, w in enumerate(heard.split())
            ]
            out = stt_final_pass.select_text(ws, live)
            assert (
                out is None
                or out.replace(" ", "").lower() == live.replace(" ", "").lower()
            ), out
    # A refused opener (too late) leaves the live first word alone.
    late = [
        {"text": "Tell", "start": 2.0, "end": 2.4},
        {"text": "Rade", "start": 2.4, "end": 2.8},
        {"text": "and", "start": 2.8, "end": 3.0},
    ]
    assert stt_final_pass.select_text(late, "Raid, and", names=["Raid"]) == "Raid, and"
    # A zero-length invented opener is still skipped.
    invented = [
        {"text": "The", "start": 0.0, "end": 0.0},
        {"text": "Rade", "start": 0.0, "end": 0.4},
        {"text": "and", "start": 0.4, "end": 0.6},
    ]
    text = stt_final_pass.select_text(invented, "Raid, and", names=["Raid"])
    assert text == "Raid, and"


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


def test_select_keeps_a_live_vocabulary_name() -> None:
    # Live dictation replays: the live words had the name, the re-read lost it.
    names = ("Fold", "adb", "Scout", "Playwright")
    fault = _words(
        ("Check", 0.2),
        ("the", 0.4),
        ("fault", 0.6),
        ("over", 0.9),
        ("adb", 1.2),
        ("and", 1.5),
        ("open", 1.7),
        ("Playwright", 2.0),
    )
    live = "Check the fold over ADB and open play right"
    assert stt_final_pass.select_text(fault, live, names=names) == (
        "Check the fold over ADB and open Playwright"
    )
    folder = _words(("the", 0.2), ("folder", 0.5), ("now", 0.9))
    assert stt_final_pass.select_text(folder, "the folds now", names=names) == (
        "the folds now"
    )
    # The re-read heard "Scout" as a verb, so the word it changed beside the
    # name keeps the live reading: the request stays "ask Scout".
    ill = _words(("and", 0.2), ("I'll", 0.5), ("scout", 0.8), ("what", 1.1))
    assert stt_final_pass.select_text(ill, "and ask Scout what", names=names) == (
        "and ask Scout what"
    )
    after = _words(("ask", 0.2), ("scout", 0.5), ("whether", 0.8))
    assert stt_final_pass.select_text(after, "ask Scout what", names=names) == (
        "ask Scout what"
    )
    # A capitalized ordinary word isn't a misread name: the fix beside it
    # still applies (dev call 01:54Z lost "Sparky's change" this way).
    review = _words(
        *[
            (w, 0.2 + 0.3 * n)
            for n, w in enumerate(
                "Have Codex review Sparky's change before Nyx looks at it.".split()
            )
        ]
    )
    assert (
        stt_final_pass.select_text(
            review,
            "Have Codex Review Spark is changed before Nix looks at it?",
            names=("Codex", "Sparky", "Nyx", "Scout"),
        )
        == "Have Codex review Sparky's change before Nyx looks at it."
    )
    # A correction away from the misread name still applies.
    far = _words(("Fable", 0.2), ("and", 0.5), ("ask", 0.8), ("scout", 1.1))
    assert stt_final_pass.select_text(far, "babel and ask Scout", names=names) == (
        "Fable and ask Scout"
    )
    # A re-read spelling another vocabulary name still replaces one.
    codex = _words(("ask", 0.2), ("Codex", 0.5), ("now", 0.9))
    assert (
        stt_final_pass.select_text(codex, "ask code now", names=("Code", "Codex"))
        == "ask Codex now"
    )
    # Without the vocabulary the re-read's plain words still fix a live word.
    assert stt_final_pass.select_text(folder, "the folds now") == "the folder now"


def test_drops_name() -> None:
    names = ("Scout", "Fold", "Home Assistant")
    assert stt_final_pass.drops_name("and I'll Scout what", "and I'll see what", names)
    assert not stt_final_pass.drops_name("the folds now", "The fold now.", names)
    assert not stt_final_pass.drops_name("plain words", "Plain words.", names)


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
    handler.review.seconds = 0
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
        await handler.set_phase("waiting_llm")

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

    handler.generate_response = generate  # type: ignore[method-assign]
    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    monkeypatch.setattr("bawthub.utterance_review.clean_transcript", clean)
    return handler, sent, cleaned, prompts


@pytest.mark.asyncio
async def test_reread_replaces_live_words_before_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The clip starts 0.6 s before the first live word (input second 0.4).
    handler, sent, cleaned, prompts = _handler(
        monkeypatch, _words(("use", 0.6), ("Fable", 1.0))
    )
    await handler.review.submit_or_review()
    assert cleaned == ["use Fable"]
    assert sent == ["use Fable"]
    assert prompts == ["Which model? Glossary: Fable."]


@pytest.mark.asyncio
async def test_failed_reread_keeps_live_words(monkeypatch: pytest.MonkeyPatch) -> None:
    handler, sent, cleaned, _ = _handler(monkeypatch, None)
    await handler.review.submit_or_review()
    assert cleaned == ["use babel"]
    assert sent == ["use babel"]


@pytest.mark.asyncio
async def test_whisper_call_provider_skips_the_reread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, sent, _, prompts = _handler(monkeypatch, _words(("x", 0.6), ("y", 1.0)))
    handler.stt_link.provider = "whisper"
    await handler.review.submit_or_review()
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
    task = asyncio.create_task(handler.review.submit_or_review())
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
    await handler.stt_loop(stt)  # type: ignore[arg-type]
    text = handler.chatbot.chat_history[-1]["content"]
    assert text == "check AdGuard and Unraid."
    assert len(handler.turn_word_secs) == len(text.split()) == 4


def test_discard_clears_the_turn_word_times() -> None:
    handler = BawtHubHandler()
    handler.turn_word_secs = [1.0]
    asyncio.get_event_loop().run_until_complete(handler.discard_user_turn())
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
    await handler.review.submit_or_review()
    assert prompts == []
    assert sent == ["use babel"]


@pytest.mark.asyncio
async def test_reread_logs_that_it_changed_the_words_but_not_the_words(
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
            _ahead(np.zeros(24000, np.float32)),
            "use babel",
            source="dictation",
            end_sec=1.0,
            word_secs=[0.1, 0.4],
        )
    assert out == "use Fable"
    assert "changed the words" in caplog.text
    assert "babel" not in caplog.text and "Fable" not in caplog.text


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


VOCAB = ["Raid", "Lyx", "Tamsin", "Ledger"]


@pytest.mark.parametrize(
    ("heard", "want"),
    [
        (
            "Tell Rade and Tamsin to pick up the card",
            "Tell Raid and Tamsin to pick up the card",
        ),
        ("ask Lix about it", "ask Lyx about it"),
        ("is that Rade's fix?", "is that Raid's fix?"),
        ("ask Raid and Tamsin", "ask Raid and Tamsin"),
        ("Rade went home", "Rade went home"),  # sentence start: not a name cue
        ("I'll rade it", "I'll rade it"),  # lowercase: not a name
        ("ask Ladder", "ask Ladder"),  # different sound
    ],
)
def test_apply_aliases(heard: str, want: str) -> None:
    assert stt_final_pass.apply_aliases(heard, VOCAB) == want


def test_alias_needs_the_name_in_the_vocabulary() -> None:
    assert stt_final_pass.apply_aliases("Tell Rade hi", ["Tamsin"]) == "Tell Rade hi"


def test_alias_skips_numbered_names_and_quoted_sentence_starts() -> None:
    assert stt_final_pass.apply_aliases("Tell Rade hi", ["Raid-2"]) == "Tell Rade hi"
    assert stt_final_pass.apply_aliases("Tell Rade2 hi", ["Raid"]) == "Tell Rade2 hi"
    assert (
        stt_final_pass.apply_aliases('He said "Hi." Rade arrived', ["Raid"])
        == 'He said "Hi." Rade arrived'
    )
    assert stt_final_pass.apply_aliases("Tell Rade, hi", ["Raid"]) == "Tell Raid, hi"


def test_alias_skips_an_ambiguous_sound() -> None:
    assert (
        stt_final_pass.apply_aliases("Tell Rade hi", ["Raid", "Rayd"]) == "Tell Rade hi"
    )


def test_dictation_takes_a_re_read_of_run_together_live_words() -> None:
    # TASK-3331 r3252f s16_v1: live ran "Tell Cade and" into one word.
    words = _words(
        ("Tell", 0.0), ("Cade", 0.32), ("and", 0.64), ("Rivet", 0.76), ("to", 1.04)
    )
    assert (
        stt_final_pass.select_text(words, "Tolkaden Rivet to")
        == "Tell Cade and Rivet to"
    )
    # Unlike letters stay live, and a call never merges.
    assert str(stt_final_pass.select_text(words, "Banana Rivet to")).startswith(
        ("Banana", "None")
    )
    assert str(
        stt_final_pass.select_text(words, "Tolkaden Rivet to", 0.0, [0.3, 0.8, 1.0])
    ).startswith(("Tolkaden", "None"))


def test_re_read_commas_need_a_pause() -> None:
    # TASK-3331 r3252f s16_v2: Whisper's "Tell, Caid, and" had no pauses.
    words = [
        {"text": "Tell,", "start": 0.0, "end": 0.36},
        {"text": "Caid,", "start": 0.52, "end": 0.72},
        {"text": "and", "start": 0.78, "end": 0.84},
        {"text": "Rivet", "start": 0.84, "end": 1.16},
    ]
    assert (
        stt_final_pass.select_text(words, "tell Kate and Rivette")
        == "Tell Caid and Rivet"
    )
    paused = [
        {"text": "No,", "start": 0.0, "end": 0.4},
        {"text": "that's", "start": 1.06, "end": 1.42},
    ]
    assert stt_final_pass.select_text(paused, "no that's") == "No, that's"


def test_dictation_merge_keeps_the_opener_guards() -> None:
    # Codex review cmxpnpe86: a leading +2 merge must not reverse a command.
    def heard(start: float, zero_and: bool) -> list[dict]:
        times = [
            (start, start + 0.16),
            (start + 0.16, start + 0.16 if zero_and else start + 0.3),
            (start + 0.3, start + 0.54),
            (start + 0.54, start + 0.8),
        ]
        return [
            {"text": t, "start": a, "end": b}
            for t, (a, b) in zip(["Go", "and", "install", "it"], times, strict=True)
        ]

    assert stt_final_pass.select_text(heard(0.0, True), "Uninstall it") in (
        None,
        "Uninstall it",
    )
    assert stt_final_pass.select_text(heard(2.0, False), "Uninstall it") in (
        None,
        "Uninstall it",
    )
    zero_go = heard(0.0, False)
    zero_go[0]["end"] = 0.0
    assert stt_final_pass.select_text(zero_go, "Uninstall it") in (None, "Uninstall it")


def _spoken(text: str) -> list[dict]:
    return _words(*((w, 0.3 * i) for i, w in enumerate(text.split())))


def test_dictation_takes_the_whole_reread_when_the_live_words_are_bad() -> None:
    # TASK-3800: a noisy microphone; the merge kept nearly all the live words.
    live = "and the next group to stay is probably for the left side of the pool bar."
    said = "Move the save button to the left side of the toolbar."
    assert stt_final_pass.select_text(_spoken(said), live) == said
    # A call may hold a bystander's words, so it still only corrects.
    secs = [0.3 * i for i in range(len(live.split()))]
    assert stt_final_pass.select_text(_spoken(said), live, 0.0, secs) != said


def test_dictation_keeps_the_live_words_over_an_unsafe_reread() -> None:
    live = "please do not delete the old backup from the server"
    # Mostly agreeing: a lost negation is not taken.
    text = stt_final_pass.select_text(
        _spoken("please go to delete an old backup on the server"), live
    )
    assert text is not None and "not" in text.split()
    # A re-read that stopped early doesn't replace the message.
    text = stt_final_pass.select_text(_spoken("please move"), live)
    assert text is None or text.endswith("backup from the server")
    # Nor does one that lost a vocabulary name.
    text = stt_final_pass.select_text(
        _spoken("I will scout on the way over to see that"),
        "ask Scout when they went out to sea at",
        names=["Raid", "Scout"],
    )
    assert text is not None and "Scout" in text


# TASK-4115: the live recognizer stopped mid-sentence, the re-read has the rest.
_SMELL = _words(
    ("The", 0.6), ("sharp", 0.9), ("smell", 1.3), ("of", 1.7), ("paint", 2.0),
    ("filled", 2.4), ("it.", 2.8),
)  # fmt: skip


def _ending(words: list[dict], live: str, secs: list[float]) -> str | None:
    found = stt_final_pass.missing_ending(words, live, 10.0, secs)
    return found and found.text


def test_missing_ending_is_what_follows_the_last_live_word() -> None:
    secs = [10.8, 11.1, 11.5, 11.9]
    found = stt_final_pass.missing_ending(_SMELL, "The sharp smell of", 10.0, secs)
    assert found is not None and found.text == "paint filled it."
    assert found.spans[0] == pytest.approx((12.0, 12.3))
    # The last live word was misheard: the ending still starts after it.
    assert _ending(_SMELL, "The sharp smell off", secs) == "paint filled it."
    # select_text alone never adds it.
    assert (
        stt_final_pass.select_text(_SMELL, "The sharp smell of", 10.0, secs)
        == "The sharp smell of"
    )


def test_nothing_is_missing_when_the_reread_only_differs() -> None:
    secs = [10.8, 11.1]
    same = _words(("until", 0.6), ("tomorrow", 0.9))
    assert _ending(same, "until tomorrow", secs) is None
    split = _words(("until", 0.6), ("to", 0.9), ("-morrow?", 1.1))
    assert _ending(split, "until tomorrow?", secs) is None
    split = _words(("until", 0.6), ("a", 0.9), ("dictation", 1.1))
    assert _ending(split, "until addiction", secs) is None
    twice = _words(("until", 0.6), ("tomorrow", 0.9), ("tomorrow", 1.3))
    assert _ending(twice, "until tomorrow", secs) is None


def test_an_invented_or_much_later_ending_is_ignored() -> None:
    secs = [10.8, 11.1]
    later = _words(("ask", 0.6), ("Fable", 0.9), ("goodnight", 4.0))
    assert _ending(later, "ask Fable", secs) is None
    invented = [
        *_words(("ask", 0.6), ("Fable", 0.9)),
        {"text": "please", "start": 1.3, "end": 1.3},
    ]
    assert _ending(invented, "ask Fable", secs) is None


@pytest.mark.parametrize("spoken", [True, False])
def test_reread_adds_an_ending_only_when_confirmed(
    monkeypatch: pytest.MonkeyPatch, spoken: bool
) -> None:
    async def settings() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(True, ())

    async def transcribe(*_args: object, **_kw: object) -> list[dict]:
        return _SMELL

    async def confirm(_spans: object, within: bool) -> bool:
        return spoken and not within

    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    text = asyncio.run(
        stt_final_pass.reread(
            _ahead(np.full(24000 * 4, 0.1, np.float32), 10.0),
            "The sharp smell of.",
            source="call",
            end_sec=14.0,
            word_secs=[10.8, 11.1, 11.5, 11.9],
            confirm_spoken=confirm,
        )
    )
    if spoken:
        assert text == "The sharp smell of paint filled it."
    else:
        assert "paint" not in (text or "")


# --- TASK-4151: speech longer than one Whisper window -----------------------


def _speech(sec: float, *pauses: float) -> np.ndarray:
    """Noise with a half-second pause at each given second."""
    audio = np.random.default_rng(1).normal(0, 0.1, int(sec * 24000))
    for at in pauses:
        audio[int(at * 24000) : int((at + 0.5) * 24000)] = 0
    return audio.astype(np.float32)


def _service(
    monkeypatch: pytest.MonkeyPatch, *, enabled: bool = True, fail: int | None = None
) -> list[tuple[float, str]]:
    """A speech service that hears one word per window: "word0", "word1"…"""
    calls: list[tuple[float, str]] = []

    async def settings() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(enabled, ("Fable",))

    async def transcribe(
        audio: np.ndarray, prompt: str, _timeout: float = 2.0
    ) -> list[dict] | None:
        calls.append((audio.size / 24000, prompt))
        n = len(calls) - 1
        return None if n == fail else _words((f"word{n}", 1.0))

    monkeypatch.setattr(stt_final_pass, "configured", lambda: True)
    monkeypatch.setattr(stt_final_pass, "settings", settings)
    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    return calls


def test_a_window_ends_at_a_pause_or_at_the_limit() -> None:
    cut = stt_final_pass.find_cut(_speech(20, 5, 15))
    assert cut is not None and 15 <= cut / 24000 <= 15.5  # 5 s is too early
    assert stt_final_pass.find_cut(_speech(20)) is None
    assert stt_final_pass.find_cut(_speech(27), force=True) is not None
    assert stt_final_pass.find_cut(_speech(5, 2), force=True) is None


@pytest.mark.asyncio
async def test_long_speech_is_read_while_it_goes_on(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _service(monkeypatch)
    ahead = _ahead(_speech(70, 15, 31), 100.0)
    secs = [100.0 + s for s in range(70)]
    for now in np.arange(100.0, 170.0, 0.08):
        ahead.advance(float(now), secs)
        await asyncio.sleep(0)
    read_early = len(calls)
    assert await ahead.finish(170.0, secs, 1.0)
    # Only the last window is left for the end; the third had no pause to use.
    assert read_early == 3 and len(calls) == 4
    assert all(size <= stt_final_pass.MAX_CLIP_SEC for size, _ in calls)
    assert sum(size for size, _ in calls) == pytest.approx(70, abs=0.01)
    # Words are timed on the input clock and prompt the window after them.
    assert [w["text"] for w in ahead.words] == ["word0", "word1", "word2", "word3"]
    assert 115 < ahead.words[1]["start"] < 117
    assert "word0" in calls[1][1] and calls[1][1].endswith("Glossary: Fable.")


@pytest.mark.asyncio
async def test_the_silence_after_the_last_word_is_not_a_window_of_its_own(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Whisper is slow on silence and writes "Thank you." for it."""
    calls = _service(monkeypatch)
    audio = _speech(20)
    audio[14 * 24000 :] = 0
    ahead = _ahead(audio)
    secs = [float(s) for s in range(1, 15)]
    for now in np.arange(0.0, 20.0, 0.08):
        ahead.advance(float(now), secs)
        await asyncio.sleep(0)
    assert await ahead.finish(20.0, secs, 1.0)
    assert [size for size, _ in calls] == [20.0]


@pytest.mark.asyncio
async def test_a_window_without_live_words_is_not_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _service(monkeypatch)
    ahead = _ahead(_speech(40, 15))
    ahead.advance(17.0, [20.0])
    assert await ahead.finish(40.0, [20.0], 1.0)
    assert len(calls) == 1 and 24 < calls[0][0] < 25


@pytest.mark.asyncio
async def test_a_failed_window_keeps_its_live_words(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _service(monkeypatch, fail=0)
    live = "alpha beta gamma delta epsilon zeta word1"
    text = await stt_final_pass.reread(
        _ahead(_speech(40, 15)),
        live,
        source="dictation",
        end_sec=40.0,
        word_secs=[1.0, 5.0, 9.0, 12.0, 13.0, 14.0, 17.0],
    )
    assert text is None or text == live


@pytest.mark.asyncio
async def test_a_skipped_pass_says_why_without_the_words(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    for enabled, reason in ((False, "switched off"), (True, "nothing came back")):
        _service(monkeypatch, enabled=enabled, fail=0)
        caplog.clear()
        with caplog.at_level("INFO", logger="bawthub.stt_final_pass"):
            await stt_final_pass.reread(
                _ahead(_speech(9)),
                "secret words",
                source="call",
                end_sec=9.0,
                word_secs=[1.0, 2.0],
            )
        assert f"skipped (call): {reason}" in caplog.text
        assert "9.0s" in caplog.text and "secret" not in caplog.text


_GARBLED = "we are done any youtube pin her to the wall"
_SPOKEN = "we are done and I need you to pin her to the wall"


@pytest.mark.parametrize("answer", ["caller", "someone else", "slow", "error"])
def test_a_garbled_phrase_is_reworded_only_in_the_callers_voice(
    monkeypatch: pytest.MonkeyPatch, answer: str
) -> None:
    _service(monkeypatch)
    spoken = _SPOKEN.split()
    asked: list[tuple[object, bool]] = []

    async def transcribe(*_args: object, **_kw: object) -> list[dict]:
        return _words(*((w, 0.5 + i * 0.3) for i, w in enumerate(spoken)))

    async def confirm(spans: object, within: bool) -> bool:
        asked.append((spans, within))
        if answer == "slow":
            await asyncio.sleep(5)
        if answer == "error":
            raise RuntimeError
        return answer == "caller"

    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    monkeypatch.setattr(stt_final_pass, "CONFIRM_SEC", 0.05)
    # The two garbled words were accepted in the middle of what was really said.
    secs = [0.5, 0.8, 1.1, 1.9, 2.3, *(2.9 + i * 0.3 for i in range(5))]
    text = asyncio.run(
        stt_final_pass.reread(
            _ahead(_speech(6)),
            _GARBLED,
            source="call",
            end_sec=6.0,
            word_secs=secs,
            confirm_spoken=confirm,
        )
    )
    assert len(asked) == 1 and asked[0][1]
    assert (text or _GARBLED) == (_SPOKEN if answer == "caller" else _GARBLED)


@pytest.mark.parametrize("live", ["Witches bigger this or that?", "Witches bigger?"])
def test_two_words_run_together_are_both_kept_in_the_callers_voice(live: str) -> None:
    """TASK-4599: "Which is" heard live as "Witches" lost its "is"."""
    said = "Which is " + live.split(" ", 1)[1]
    words = _words(*((w, 0.6 + i * 0.3) for i, w in enumerate(said.split())))
    secs = [1.0, *(1.4 + i * 0.3 for i in range(len(live.split()) - 1))]
    contested: list[stt_final_pass.Span] = []
    text = stt_final_pass.select_text(words, live, 0.0, secs, contested=contested)
    assert text == said.replace(" is", "", 1) and len(contested) == 1
    text = stt_final_pass.select_text(words, live, 0.0, secs, confirmed=contested)
    assert text == said
    # Dictation has no bystander to keep out.
    assert stt_final_pass.select_text(words, live) == said


@pytest.mark.parametrize(
    ("live", "secs", "said", "phrase_confirmed"),
    [
        ("Try witches", [0.4, 1.1], "Try Which is", True),
        # Only the ending is confirmed: it still adds the word.
        ("Try witches", [0.4, 1.1], "Try Which is", False),
        (
            "Please go and tell him that sparkle",
            [0.3 + i * 0.3 for i in range(7)],
            "Please go and tell him that Spark will do",
            True,
        ),
    ],
)
def test_the_last_words_are_added_only_once(
    monkeypatch: pytest.MonkeyPatch,
    live: str,
    secs: list[float],
    said: str,
    phrase_confirmed: bool,
) -> None:
    """TASK-4599: a confirmed last phrase is not also a missed ending."""
    _service(monkeypatch)

    async def transcribe(*_args: object, **_kw: object) -> list[dict]:
        return _words(*((w, 0.1 + i * 0.3) for i, w in enumerate(said.split())))

    async def confirm(_spans: object, within: bool) -> bool:
        return phrase_confirmed or not within

    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    text = asyncio.run(
        stt_final_pass.reread(
            _ahead(_speech(6)),
            live,
            source="call",
            end_sec=6.0,
            word_secs=secs,
            confirm_spoken=confirm,
        )
    )
    assert text == said


def test_a_reworded_phrase_must_be_where_the_live_words_were() -> None:
    contested: list[stt_final_pass.Span] = []
    words = _words(*((w, 0.5 + i * 0.3) for i, w in enumerate(_SPOKEN.split())))
    # The live words come from a second after the re-read's phrase began.
    secs = [0.5, 0.8, 1.1, 4.0, 4.3, *(4.6 + i * 0.3 for i in range(5))]
    text = stt_final_pass.select_text(words, _GARBLED, 0.0, secs, contested=contested)
    assert contested == [] and "youtube" in (text or "")


def _pausing(
    monkeypatch: pytest.MonkeyPatch, words: list[dict] | None
) -> tuple[BawtHubHandler, list[str], list[str], list[str]]:
    """A caller whose level is known and who has just gone quiet."""
    handler, sent, cleaned, prompts = _handler(monkeypatch, words)
    handler.turn_live_words = ["use", "babel"]
    handler.speaker_gate.threshold_db = lambda _now: -40.0  # type: ignore[method-assign]
    handler.speaker_gate.peak_db = lambda _s, _e: -80.0  # type: ignore[method-assign]
    return handler, sent, cleaned, prompts


async def _settle() -> None:
    for _ in range(20):
        await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_words_prepared_during_the_pause_are_used(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4250: the turn ends with its re-read and cleanup already done."""
    handler, sent, cleaned, prompts = _pausing(
        monkeypatch, _words(("use", 0.6), ("Fable", 1.0))
    )
    handler.review.prepare()
    await _settle()
    assert cleaned == ["use Fable"]
    # Nothing changes for the caller until the turn ends.
    assert handler.chatbot.chat_history[-1]["content"] == "use babel"
    assert sent == []

    handler.review.prepare()  # the next frames ask for nothing more
    await _settle()
    await handler.review.submit_or_review()
    assert sent == ["use Fable"]
    assert len(prompts) == len(cleaned) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("reading_done", [True, False])
async def test_words_after_the_early_read_throw_it_away(
    monkeypatch: pytest.MonkeyPatch, reading_done: bool
) -> None:
    """A caller who goes on after a thinking pause (TASK-4142)."""
    words = _words(("use", 0.6), ("Fable", 1.0))
    handler, sent, cleaned, prompts = _pausing(monkeypatch, words)
    handler.review.prepare()
    if reading_done:
        await _settle()
    handler.chatbot.chat_history[-1]["content"] += " please"
    handler.turn_live_words.append("please")
    handler.turn_word_secs.append(2.0)
    words.extend(_words(("please.", 1.6)))
    await handler.review.submit_or_review()
    assert sent == ["use Fable please."]
    assert cleaned[-1] == "use Fable please."
    assert len(prompts) == 2


@pytest.mark.asyncio
async def test_voice_after_the_early_read_is_read_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The live recognizer may have missed what was said since."""
    handler, sent, cleaned, prompts = _pausing(
        monkeypatch, _words(("use", 0.6), ("Fable", 1.0))
    )
    handler.review.prepare()
    await _settle()
    handler.speaker_gate.peak_db = lambda _s, _e: -20.0  # type: ignore[method-assign]
    await handler.review.submit_or_review()
    assert len(prompts) == 2
    # The same words came back, so their cleanup still counts.
    assert cleaned == ["use Fable"]
    assert sent == ["use Fable"]


@pytest.mark.asyncio
@pytest.mark.parametrize("late_word", ["now", "not"])
async def test_a_last_word_written_late_was_already_read(
    monkeypatch: pytest.MonkeyPatch, late_word: str
) -> None:
    """TASK-4671: the early read had "now." before the live recognizer did. A
    different word is read again."""
    words = _words(("use", 0.6), ("babel", 1.0), ("now.", 1.6))
    handler, sent, cleaned, prompts = _pausing(monkeypatch, words)

    async def caller_said(_spans: object, _within: bool) -> bool:
        return True

    handler.review._caller_said = caller_said  # type: ignore[method-assign]
    handler.review.prepare()
    await _settle()
    assert cleaned == ["use babel now."]
    handler.chatbot.chat_history[-1]["content"] += f" {late_word}"
    handler.turn_live_words.append(late_word)
    handler.turn_word_secs.append(1.6)
    if late_word == "now":
        handler.review.prepare()  # nothing left to prepare
        await _settle()
    await handler.review.submit_or_review()
    assert len(sent) == 1
    if late_word == "now":
        assert sent == ["use babel now."]
        assert len(prompts) == len(cleaned) == 1
    else:
        assert len(prompts) == 2


@pytest.mark.asyncio
async def test_a_last_word_written_during_the_read_is_still_cleaned_early(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4671: the read was used but its cleanup only began at the pause."""
    words = _words(("use", 0.6), ("babel", 1.0), ("now.", 1.6))
    handler, sent, cleaned, prompts = _pausing(monkeypatch, words)

    async def caller_said(_spans: object, _within: bool) -> bool:
        return True

    handler.review._caller_said = caller_said  # type: ignore[method-assign]
    handler.review.prepare()
    handler.chatbot.chat_history[-1]["content"] += " now"
    handler.turn_live_words.append("now")
    handler.turn_word_secs.append(1.6)
    await _settle()
    for _ in range(2):  # the next frames ask for the cleanup, once
        handler.review.prepare()
        await _settle()
    assert cleaned == ["use babel now."]
    await handler.review.submit_or_review()
    assert sent == ["use babel now."]
    assert len(prompts) == len(cleaned) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("written", [True, False])
async def test_a_last_word_not_known_as_theirs_waits_for_the_live_one(
    monkeypatch: pytest.MonkeyPatch, written: bool
) -> None:
    """TASK-4671: too short to tell whose it is, "now." is ready if the live
    recognizer writes it, and is never sent if it doesn't."""
    words = _words(("use", 0.6), ("babel", 1.0), ("now.", 1.6))
    handler, sent, cleaned, prompts = _pausing(monkeypatch, words)

    async def caller_said(_spans: object, _within: bool) -> bool:
        return False

    handler.review._caller_said = caller_said  # type: ignore[method-assign]
    handler.review.prepare()
    await _settle()
    if written:
        handler.chatbot.chat_history[-1]["content"] += " now"
        handler.turn_live_words.append("now")
        handler.turn_word_secs.append(1.6)
    await handler.review.submit_or_review()
    assert sent == ["use babel now." if written else "use babel"]
    assert len(prompts) == 1
    assert len(cleaned) == (1 if written else 2)


@pytest.mark.asyncio
async def test_nothing_is_prepared_while_the_caller_is_heard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handler, _, cleaned, prompts = _pausing(monkeypatch, _words(("use", 0.6)))
    handler.speaker_gate.peak_db = lambda _s, _e: -20.0  # type: ignore[method-assign]
    handler.review.prepare()
    await _settle()
    assert prompts == cleaned == []


@pytest.mark.asyncio
async def test_a_read_that_missed_the_end_of_the_sound_is_done_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TASK-4671: prepared between two words, then the caller finished."""
    handler, sent, cleaned, prompts = _pausing(
        monkeypatch, _words(("use", 0.6), ("Fable", 1.0))
    )
    handler.review.prepare()
    await _settle()
    assert len(prompts) == 1
    # Sound at 3.2 s, after the first read ended at 3.0 s; quiet again by 3.5.
    now = 3.5
    handler.audio_received_sec = lambda: now  # type: ignore[method-assign]
    handler.speaker_gate.peak_db = (  # type: ignore[method-assign]
        lambda start, end: -20.0 if start <= 3.2 <= end else -80.0
    )

    async def transcribe(*_args: object, **_kw: object) -> list[dict]:
        prompts.append("again")
        return _words(("use", 0.6), ("Fable", 1.0), ("now.", 2.7))

    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    handler.review.prepare()
    await _settle()
    assert len(prompts) == 2
    handler.review.prepare()  # that one covers it all
    await _settle()
    await handler.review.submit_or_review()
    assert len(prompts) == 2
    assert sent == [cleaned[-1]]


@pytest.mark.asyncio
async def test_a_fork_is_finished_without_touching_the_original(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def settings() -> stt_final_pass.Settings:
        return stt_final_pass.Settings(True, ())

    async def transcribe(
        audio: np.ndarray, prompt: str, timeout_sec: float = 2.0
    ) -> list[dict] | None:
        return _words(("hello", 0.1))

    monkeypatch.setattr(stt_final_pass, "settings", settings)
    monkeypatch.setattr(stt_final_pass, "transcribe", transcribe)
    ahead = _ahead(_speech(6))
    fork = ahead.fork()
    assert fork is not None
    assert await fork.finish(4.0, [0.5], 1.0) is True
    assert [w["text"] for w in fork.words] == ["hello"]
    assert ahead.words == []
    assert await ahead.finish(6.0, [0.5], 1.0) is True
    assert [w["text"] for w in ahead.words] == ["hello"]
