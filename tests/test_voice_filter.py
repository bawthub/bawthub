"""TASK-2957: voice calls keep only the caller's own voice."""

import asyncio
import threading

import numpy as np
import pytest

from bawthub import voice_filter as vf_module
from bawthub.voice_filter import (
    ENROLL_SEC,
    SAMPLE_RATE,
    VoiceFilter,
    VoiceProfile,
    clean_stretches,
)

OWNER = np.array([1.0, 0.0, 0.0], np.float32)
OTHER = np.array([0.0, 1.0, 0.0], np.float32)


def fake_embedder(samples: np.ndarray) -> np.ndarray:
    # The test "voice" is the signal's sign: positive = owner, negative = other.
    return OWNER if float(samples.mean()) > 0 else OTHER


class MemoryStore:
    def __init__(self, profile: VoiceProfile | None = None) -> None:
        self.profiles: dict[str, VoiceProfile] = {"user-a": profile} if profile else {}
        self.saves = 0

    def load(self, user_id: str) -> VoiceProfile | None:
        return self.profiles.get(user_id)

    def save(self, user_id: str, profile: VoiceProfile) -> None:
        self.saves += 1
        self.profiles[user_id] = profile

    def delete(self, user_id: str) -> None:
        self.profiles.pop(user_id, None)


def feed(vf: VoiceFilter, start: float, seconds: float, sign: float) -> float:
    t, step = start, 0.08
    while t < start + seconds - 1e-9:
        t += step
        vf.add_audio(t, np.full(int(step * SAMPLE_RATE), 0.1 * sign, np.float32))
    return t


def words(start: float, end: float) -> list[float]:
    """Word times all through a stretch of speech."""
    return [float(t) for t in np.arange(start + 0.4, end - 0.5, 0.4)]


async def make(
    profile: VoiceProfile | None = None,
) -> tuple[VoiceFilter, MemoryStore]:
    store = MemoryStore(profile)
    vf = VoiceFilter(embedder=fake_embedder, store=store, threshold=0.35)
    vf.set_user("user-a")
    await vf.wait_loaded()
    return vf, store


def enrolled() -> VoiceProfile:
    return VoiceProfile(OWNER.copy(), ENROLL_SEC)


def test_no_profile_passes_everything() -> None:
    async def run() -> None:
        vf, _ = await make()
        feed(vf, 0, 3, -1)
        assert await vf.accept_word(1.5)

    asyncio.run(run())


def test_word_before_a_silence_is_judged_by_the_sound_that_ended() -> None:
    async def run() -> None:
        vf, _ = await make(enrolled())
        feed(vf, 0, 3, 1)
        assert await vf.accept_word(1.5)
        end = feed(vf, 3, 0.4, 1)
        feed(vf, end, 1.5, -1)  # stands in for the silence after the word
        assert not await vf.accept_word(end + 0.5)
        assert await vf.accept_word(end + 0.5, sound_end=end)

    asyncio.run(run())


def test_enrolled_profile_drops_other_voice_and_keeps_owner() -> None:
    async def run() -> None:
        vf, _ = await make(enrolled())
        feed(vf, 0, 3, 1)
        feed(vf, 3, 3, -1)
        assert await vf.accept_word(1.5)
        assert not await vf.accept_word(4.5)

    asyncio.run(run())


def test_profile_from_another_route_never_drops_the_caller() -> None:
    # Regression: a caller enrolled on one route scores 0.27-0.34 on
    # speakerphone. Until a word clearly matches, the call fails open.
    async def run() -> None:
        weak = np.array([0.3, 0.0, np.sqrt(1 - 0.09)], np.float32)
        vf, _ = await make(VoiceProfile(weak, ENROLL_SEC))
        feed(vf, 0, 6, 1)
        assert await vf.accept_word(1.5)
        assert await vf.accept_word(4.5)
        assert not vf.confirmed

    asyncio.run(run())


def test_other_voice_before_confirmation_passes_then_drops_after() -> None:
    async def run() -> None:
        vf, _ = await make(enrolled())
        feed(vf, 0, 3, -1)
        feed(vf, 3, 3, 1)
        feed(vf, 6, 3, -1)
        assert await vf.accept_word(1.5)
        assert await vf.accept_word(4.5)
        assert not await vf.accept_word(7.5)

    asyncio.run(run())


def test_switched_off_passes_everything_and_does_not_learn() -> None:
    async def run() -> None:
        vf, store = await make(enrolled())
        vf.enabled = False
        feed(vf, 0, 4, -1)
        assert await vf.accept_word(2.0)
        await vf.learn_turn(words(0, 4), [])
        assert store.saves == 0

    asyncio.run(run())


def test_turns_enroll_until_active_then_persist() -> None:
    async def run() -> None:
        vf, store = await make()
        end = 0.0
        while not vf.active:
            start = end
            end = feed(vf, start, 5, 1)
            await vf.learn_turn(words(start, end), [])
        assert vf.profile is not None and vf.profile.seconds >= ENROLL_SEC
        assert store.saves >= 4
        assert store.profiles["user-a"] is vf.profile

    asyncio.run(run())


def test_active_profile_ignores_a_turn_from_someone_else() -> None:
    async def run() -> None:
        vf, store = await make(enrolled())
        end = feed(vf, 0, 5, -1)
        await vf.learn_turn(words(0, end), [])
        assert store.saves == 0
        assert vf.profile is not None and vf.profile.seconds == ENROLL_SEC

    asyncio.run(run())


def _shares_embedder(samples: np.ndarray) -> np.ndarray:
    # A clip holding both voices sounds like each by its share of the sound.
    mine = float((samples > 0).mean())
    vec = np.array([mine, 1.0 - mine, 0.0], np.float32)
    return vec / np.linalg.norm(vec)


async def _learned_from(
    words_in: list[float], rejected: list[float]
) -> tuple[VoiceProfile, MemoryStore]:
    """5 s of the caller, then 4 s of someone else, learned as one turn."""
    store = MemoryStore(enrolled())
    vf = VoiceFilter(embedder=_shares_embedder, store=store, threshold=0.35)
    vf.set_user("user-a")
    await vf.wait_loaded()
    feed(vf, 0, 5, 1)
    feed(vf, 5, 4, -1)
    await vf.learn_turn(words_in, rejected)
    assert vf.profile is not None
    return vf.profile, store


def test_a_voice_turned_away_teaches_the_profile_nothing() -> None:
    """TASK-4226: the profile moved toward whoever spoke after the caller."""

    async def run() -> None:
        # The other voice's first word got in before the rest was turned away.
        profile, store = await _learned_from([*words(0, 5), 5.3], [5.8, 6.4, 7.0])
        assert store.saves == 1
        assert profile.seconds > ENROLL_SEC
        assert float(profile.embedding @ OTHER) == pytest.approx(0.0, abs=1e-6)

    asyncio.run(run())


def test_another_voice_let_in_is_not_learned_with_the_caller() -> None:
    async def run() -> None:
        # Words 0.4-3.0 are one full chunk of the caller, 6-8 another voice.
        profile, store = await _learned_from([*words(0, 3.4), *words(6, 9)], [])
        assert store.saves == 1
        assert float(profile.embedding @ OTHER) < 0.05

    asyncio.run(run())


def test_a_turn_with_little_clean_speech_teaches_nothing() -> None:
    async def run() -> None:
        _, store = await _learned_from(words(0, 5), [1.0, 3.0, 4.5])
        assert store.saves == 0

    asyncio.run(run())


def test_only_the_sound_of_the_words_is_learned() -> None:
    # Not the silence after them, or what is said during the countdown.
    assert clean_stretches([1.0, 1.5, 4.0], []) == [(0.6, 2.1), (3.6, 4.6)]
    assert clean_stretches([1.0, 1.5, 4.0], [5.0]) == [(0.6, 2.1)]
    assert clean_stretches([], [5.0]) == []


def test_missing_model_fails_open(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vf_module, "default_embedder", lambda: None)

    async def run() -> None:
        vf = VoiceFilter(store=MemoryStore(enrolled()))
        vf.set_user("user-a")
        feed(vf, 0, 3, -1)
        await vf.wait_loaded()
        assert not vf.loading and not vf.active
        assert await vf.accept_word(1.5)

    asyncio.run(run())


def test_the_model_loads_off_the_call_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    loaded_on: list[threading.Thread] = []

    def load() -> vf_module.Embedder:
        loaded_on.append(threading.current_thread())
        return fake_embedder

    monkeypatch.setattr(vf_module, "default_embedder", load)

    async def run() -> None:
        vf = VoiceFilter(store=MemoryStore(enrolled()))
        vf.set_user("user-a")
        assert await vf.accept_word(1.5), "words pass while it loads"
        await vf.wait_loaded()
        assert vf.active
        assert loaded_on and loaded_on[0] is not threading.current_thread()

    asyncio.run(run())


def raising_embedder(samples: np.ndarray) -> np.ndarray:
    raise RuntimeError("model failed")


def test_model_errors_let_words_through_and_skip_learning() -> None:
    async def run() -> None:
        store = MemoryStore(enrolled())
        vf = VoiceFilter(embedder=raising_embedder, store=store, threshold=0.35)
        vf.set_user("user-a")
        await vf.wait_loaded()
        end = feed(vf, 0, 4, -1)
        assert await vf.accept_word(2.0)
        await vf.learn_turn(words(0, end), [])
        assert store.saves == 0

    asyncio.run(run())


def test_forget_drops_the_profile_everywhere() -> None:
    async def run() -> None:
        vf, store = await make(enrolled())
        vf.forget()
        await asyncio.sleep(0.05)
        assert vf.profile is None and not vf.active
        assert "user-a" not in store.profiles

    asyncio.run(run())


def test_switching_off_mid_scoring_lets_the_word_through() -> None:
    async def run() -> None:
        gate = asyncio.Event()
        vf, _ = await make(enrolled())

        async def slow_embed(samples: np.ndarray) -> np.ndarray:
            await gate.wait()
            return OTHER

        vf._embed = slow_embed  # type: ignore[method-assign]  # pyright: ignore[reportPrivateUsage]
        feed(vf, 0, 3, -1)
        word = asyncio.create_task(vf.accept_word(1.5))
        await asyncio.sleep(0)
        vf.forget()
        gate.set()
        assert await word

    asyncio.run(run())


def test_reset_during_a_save_stays_reset() -> None:
    async def run() -> None:
        release = asyncio.Event()
        vf, store = await make()
        loop = asyncio.get_running_loop()
        real_save = store.save

        def blocked_save(user_id: str, profile: VoiceProfile) -> None:
            asyncio.run_coroutine_threadsafe(release.wait(), loop).result()
            real_save(user_id, profile)

        store.save = blocked_save  # type: ignore[method-assign]
        end = feed(vf, 0, 5, 1)
        learning = asyncio.create_task(vf.learn_turn(words(0, end), []))
        await asyncio.sleep(0.05)
        vf.enabled = False
        vf.forget()
        release.set()
        await learning
        await asyncio.sleep(0.05)
        assert "user-a" not in store.profiles
        assert vf.profile is None

    asyncio.run(run())


def _unit(*v: float) -> np.ndarray:
    a = np.array(v, np.float32)
    return a / np.linalg.norm(a)


def test_call_voiceprint_keeps_the_caller_when_the_profile_scores_low() -> None:
    # TASK-3074: on a phone route the caller confirmed at 0.60, then a whole
    # utterance of his own scored 0.0-0.33 against the stored profile and was
    # dropped. This call's own voiceprint keeps him and still drops a TV.
    profile_vec = _unit(1, 0, 0, 0)
    confirm = _unit(0.6, 0.8, 0, 0)  # 0.60 vs profile
    caller_later = _unit(0.2, 0.95, 0.24, 0)  # ~0.2 vs profile, ~0.88 vs call
    tv = _unit(0, 0, 0, 1)

    def embed(samples: np.ndarray) -> np.ndarray:
        m = float(samples.mean())
        return caller_later if m > 0.15 else confirm if m > 0 else tv

    async def run() -> None:
        store = MemoryStore(VoiceProfile(profile_vec, ENROLL_SEC))
        vf = VoiceFilter(embedder=embed, store=store, threshold=0.35)
        vf.set_user("user-a")
        await vf.wait_loaded()
        feed(vf, 0, 3, 1)
        feed(vf, 3, 3, 2)
        feed(vf, 6, 3, -1)
        assert await vf.accept_word(1.5)
        assert vf.confirmed
        assert await vf.accept_word(4.5)  # the caller, low vs profile
        assert not await vf.accept_word(7.5)  # still drops the TV

    asyncio.run(run())


def test_call_voiceprint_follows_a_call_that_turns_noisy() -> None:
    """TASK-4535: a long clear start, then the caller moves to a noisy line."""
    profile = _unit(1, 0, 0, 0)
    clear = _unit(0.8, 0.6, 0, 0)
    noisier = _unit(0.4, 0.2, 0.9, 0)  # still the profile's voice, just
    noisy = _unit(0.2, 0, 0.98, 0)  # under it alone: 0.2
    other = _unit(0.1, 0, 0.3, 0.95)  # someone else on the same noisy line
    sounds = {1: clear, 2: noisier, 3: noisy, 4: other}

    def embed(samples: np.ndarray) -> np.ndarray:
        return sounds[round(float(samples.mean()) * 10)]

    async def run() -> None:
        store = MemoryStore(VoiceProfile(profile, ENROLL_SEC))
        vf = VoiceFilter(embedder=embed, store=store, threshold=0.35)
        vf.set_user("user-a")
        await vf.wait_loaded()
        feed(vf, 0, 30, 1)
        for at in np.arange(1.0, 29.0, 0.5):  # more words than it holds
            assert await vf.accept_word(float(at))
        feed(vf, 30, 12, 2)
        feed(vf, 42, 4, 3)
        feed(vf, 46, 4, 4)
        assert not await vf.accept_word(44.0)  # as yet it only knows the clear start
        for at in np.arange(31.5, 40.5, 0.5):
            assert await vf.accept_word(float(at))
        assert await vf.accept_word(44.0)
        assert not await vf.accept_word(48.0)

    asyncio.run(run())


def test_no_call_voiceprint_before_a_user_is_set() -> None:
    vf = VoiceFilter(embedder=fake_embedder, store=MemoryStore(), threshold=0.35)
    assert vf.call_print is None


def test_call_voiceprint_resets_with_forget() -> None:
    async def run() -> None:
        vf, _ = await make(enrolled())
        feed(vf, 0, 3, 1)
        assert await vf.accept_word(1.5)
        assert vf.call_print is not None
        vf.forget()
        assert vf.call_print is None

    asyncio.run(run())


def _mix_embedder(samples: np.ndarray) -> np.ndarray:
    # The "voice" is the signal's mean: 0.1 is the caller, -0.1 the bot, and
    # anything between is a mix of the two.
    share = float(np.clip((samples.mean() + 0.1) / 0.2, 0.0, 1.0))
    vec = np.array([share, 1.0 - share, 0.0], np.float32)
    return vec / np.linalg.norm(vec)


def _heard(caller_share: float) -> np.ndarray:
    return np.full(SAMPLE_RATE * 2, 0.2 * caller_share - 0.1, np.float32)


async def _over_playback(
    caller_share: float, *, bot: float | None, profile: np.ndarray = OWNER
) -> float | None:
    vf = VoiceFilter(
        embedder=_mix_embedder,
        store=MemoryStore(VoiceProfile(profile.copy(), ENROLL_SEC)),
        threshold=0.35,
    )
    vf.set_user("user-a")
    await vf.wait_loaded()
    if bot is not None:
        vf.add_reply_audio("a", np.full(SAMPLE_RATE, 0.2 * bot - 0.1, np.float32))
        await vf.wait_bot_learned()
        assert vf.bot_print is not None
    vf.add_audio(2.0, _heard(caller_share))
    return await vf.score_over_playback(0.0, 2.0)


def test_echo_of_the_bot_never_counts_as_the_caller() -> None:
    # TASK-3836: loud echo scored 0.36-0.39 as the caller and cut the reply.
    async def run() -> None:
        before = await _over_playback(0.29, bot=None)
        assert before is not None and before >= 0.35
        assert await _over_playback(0.29, bot=0.0) == 0.0
        # Live near misses were closer to the bot by just under 0.25.
        assert await _over_playback(0.42, bot=0.0) == 0.0

    asyncio.run(run())


def test_the_caller_talking_over_echo_still_counts() -> None:
    async def run() -> None:
        alone = await _over_playback(0.45, bot=None)
        assert alone is not None and alone >= 0.35
        assert await _over_playback(0.45, bot=0.0) == alone

    asyncio.run(run())


def test_a_short_loud_word_is_judged_without_the_echo_around_it() -> None:
    # TASK-3914: the bot's echo outlasts one word, so the whole window is "the bot".
    def one_word(samples: np.ndarray) -> np.ndarray:
        if (samples > 0).mean() > 0.9:  # above zero is the caller
            return np.array([0.2, 0.0, 0.98], np.float32)  # one word: a weak match
        return np.array([0.1, 0.99, 0.0], np.float32)

    async def run() -> None:
        vf = VoiceFilter(
            embedder=one_word,
            store=MemoryStore(VoiceProfile(OWNER.copy(), ENROLL_SEC)),
            threshold=0.35,
        )
        vf.set_user("user-a")
        await vf.wait_loaded()
        vf.add_reply_audio("a", np.full(SAMPLE_RATE, -0.1, np.float32))
        await vf.wait_bot_learned()
        audio = np.full(SAMPLE_RATE * 2, -0.01, np.float32)
        audio[SAMPLE_RATE : SAMPLE_RATE * 3 // 2] = 0.1
        vf.add_audio(2.0, audio)
        assert await vf.score_over_playback(0.0, 2.0) == 0.0
        alone = await vf.score_loud_part(0.0, 2.0)
        assert alone == pytest.approx(0.2, abs=0.01)
        assert await vf.score_loud_part(0.0, 0.9) == 0.0  # only the echo

    asyncio.run(run())


def test_a_bot_that_sounds_like_the_caller_blocks_nobody() -> None:
    async def run() -> None:
        assert await _over_playback(1.0, bot=0.9) == pytest.approx(1.0)

    asyncio.run(run())


def test_a_new_reply_voice_replaces_the_bots_print() -> None:
    async def run() -> None:
        vf, _ = await make(enrolled())
        vf.add_reply_audio("a", np.full(SAMPLE_RATE, -0.1, np.float32))
        await vf.wait_bot_learned()
        assert vf.bot_print is not None
        vf.add_reply_audio("b", np.full(SAMPLE_RATE // 10, -0.1, np.float32))
        assert vf.bot_print is None

    asyncio.run(run())


def test_silence_is_not_learned_as_the_bots_voice() -> None:
    async def run() -> None:
        vf, _ = await make(enrolled())
        vf.add_reply_audio("a", np.zeros(SAMPLE_RATE * 2, np.float32))
        await vf.wait_bot_learned()
        assert vf.bot_print is None

    asyncio.run(run())


def test_a_missed_ending_must_be_the_caller_all_the_way() -> None:
    """TASK-4115: words are added only over the caller's own voice."""

    async def run() -> None:
        vf, _ = await make(enrolled())
        feed(vf, 0, 4, 1)
        feed(vf, 4, 4, -1)
        assert await vf.caller_throughout(1.0, 3.5)
        assert await vf.caller_throughout(1.0, 1.4)
        assert not await vf.caller_throughout(5.0, 7.0)
        assert not await vf.caller_throughout(1.0, 7.0)  # someone talked on
        assert not await vf.caller_throughout(1.0, 1.1)  # too short to tell
        assert not await vf.caller_throughout(20.0, 21.0)  # no audio
        assert vf.profile is not None and vf.profile.seconds == ENROLL_SEC

    asyncio.run(run())


def test_a_missed_ending_is_left_out_when_the_voice_is_unknown() -> None:
    async def run() -> None:
        vf, _ = await make()  # nobody enrolled
        feed(vf, 0, 4, 1)
        assert not await vf.caller_throughout(1.0, 3.0)
        vf, _ = await make(enrolled())
        feed(vf, 0, 4, 1)
        vf.enabled = False
        assert not await vf.caller_throughout(1.0, 3.0)
        vf = VoiceFilter(
            embedder=raising_embedder, store=MemoryStore(enrolled()), threshold=0.35
        )
        vf.set_user("user-a")
        await vf.wait_loaded()
        feed(vf, 0, 4, 1)
        assert not await vf.caller_throughout(1.0, 3.0)

    asyncio.run(run())
