"""Keep only the caller's own voice in a call's transcript (TASK-2957).

Background voices near the mic (people talking in the room) are transcribed
like the caller's. This filter learns the caller's voice from their own
submitted turns and drops words whose surrounding audio doesn't sound like
them. It fails open: with no model, no profile yet, or the filter switched
off, every word passes as before.

The voiceprint is a speaker embedding (3D-Speaker CAM++, run on CPU through
sherpa-onnx), kept per user in the Prisma-owned ``VoiceProfile`` table.
Times are seconds on the handler's input-audio clock.
"""

from __future__ import annotations

import asyncio
import bisect
import collections
import itertools
import logging
import os
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

import numpy as np

from bawthub.speaker_level_gate import (
    SILENCE_DB,
    WORD_WINDOW_AFTER_SEC,
    WORD_WINDOW_BEFORE_SEC,
    frame_level_db,
)

logger = logging.getLogger(__name__)

SAMPLE_RATE = 24000
EMBED_RATE = 16000
MODEL_NAME = "campplus-en-voxceleb-16k"
DEFAULT_MODEL_PATH = "/opt/bawthub/models/speaker/campplus.onnx"
ENV_MODEL_PATH = "VOICE_SPEAKER_MODEL"
ENV_THRESHOLD = "VOICE_FILTER_THRESHOLD"

# Measured on LibriSpeech test-clean (40 speakers): 1.5-2 s of the owner
# scores 0.5-0.85 against a 30 s profile, other people -0.1-0.3. Streaming
# words through this filter at 0.35 kept every owner word (also with another
# voice 12 dB under it) and 3% of a bystander's mid-utterance words.
DEFAULT_THRESHOLD = 0.35
# A turn updates an active profile only when it clearly sounds like the owner.
LEARN_THRESHOLD = 0.45
# TASK-3074: the stored profile is an average over every route the caller has
# used, so on a phone/earpiece route his own words can score 0.0-0.33 against
# it (a whole 11 s utterance was dropped that way). This call's own voiceprint,
# built from words that matched, is on the same mic and route; a word
# that matches either print is the caller.
# TASK-4535: it follows the last words, as a call can move from a quiet room to
# a car or a hands-free microphone. Kept from the first 40 words, it lost 24% of
# the caller's words once a clean call turned noisy (26 speakers); this loses 7%.
CALL_PRINT_WORDS = 20
# It learns a word the stored profile accepts, or one this close to itself, so
# another voice let in by mistake doesn't pull it along.
CALL_LEARN_THRESHOLD = 0.5
# Another voice on the same noisy line is a little like it too, so a word must
# match it this much better than the stored profile.
CALL_PRINT_MARGIN = 0.03
# Speech needed before the filter starts dropping words.
ENROLL_SEC = 20.0
# Cap on the profile's weight, so it keeps adapting (new mic, a cold).
MAX_WEIGHT_SEC = 300.0
WORD_BEFORE_SEC = 1.0
WORD_AFTER_SEC = 1.0
# TASK-2865: a sentence's last word is scored on this much sound up to where the
# silence starts. Half a window of silence cost 1.3% of last words (26 speakers
# reading, live recognizer); this kept them all and let no more strangers in.
LAST_WORD_SOUND_SEC = 1.5
# TASK-4115: an ending the live recognizer missed is added only when every
# stretch this long sounds like the caller. Cutting 296 sentences short (26
# speakers) this brought back 89% of the endings, and none of 148 strangers who
# talked on right after the caller got in; 1.5 s let 3 in.
ENDING_WINDOW_SEC = 1.0
MIN_ENDING_SEC = 0.2
MIN_TURN_SEC = 2.0
TURN_MAX_SEC = 20.0
CHUNK_SEC = 3.0
# TASK-4226: a word let in this close to one turned away may be the other voice
# too, since each is judged on a second of sound either side.
NEAR_REJECTED_SEC = 1.5
# TASK-4151: long enough to check the caller's voice anywhere in a long turn.
BUFFER_SEC = 180.0
# TASK-3782: while the bot's reply leaks into the mic, a short word from the
# caller scores like the echo around it (0.05-0.25). Scoring only the loudest
# part brings many back; echo alone stayed under 0.27 that way, median 0.05.
LOUD_SHARE = 0.4
LOUD_FRAME = SAMPLE_RATE // 50
# TASK-3836: loud echo of the bot can score just over the threshold against the
# caller, but it matches the bot's own voice far better: usually by 0.25 or
# more on live calls, with a few just under that cutting the reply off. The
# caller talking over echo 5-15 dB quieter is this much closer to the bot in
# only 1-4% of windows, and a bot that sounds like the caller never is.
BOT_VOICE_MARGIN = 0.15
# The bot's print starts from its first second and grows to this much speech.
BOT_PRINT_FIRST_SEC = 1.0
BOT_PRINT_CHUNK_SEC = 4.0
BOT_PRINT_MAX_SEC = 20.0
BOT_PRINT_MIN_LEVEL = 0.005


def threshold_from_env() -> float:
    try:
        return float(os.environ.get(ENV_THRESHOLD, "") or DEFAULT_THRESHOLD)
    except ValueError:
        return DEFAULT_THRESHOLD


Embedder = Callable[[np.ndarray], np.ndarray]


_extractor_lock = threading.Lock()
_extractor: object | None = None
_extractor_failed = False


def default_embedder() -> Embedder | None:
    """The shared CAM++ extractor, or None when it can't load (fail open)."""
    global _extractor, _extractor_failed
    with _extractor_lock:
        if _extractor is None and not _extractor_failed:
            path = os.environ.get(ENV_MODEL_PATH, DEFAULT_MODEL_PATH)
            try:
                import sherpa_onnx

                config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                    model=path, num_threads=1
                )
                _extractor = sherpa_onnx.SpeakerEmbeddingExtractor(config)
            except Exception as exc:  # missing wheel or model file
                _extractor_failed = True
                logger.warning("Voice filter unavailable: %s", exc)
        extractor = _extractor
    if extractor is None:
        return None

    def embed(samples_16k: np.ndarray) -> np.ndarray:
        stream = extractor.create_stream()  # type: ignore[attr-defined]
        stream.accept_waveform(EMBED_RATE, samples_16k)
        stream.input_finished()
        vec = np.asarray(extractor.compute(stream), dtype=np.float32)  # type: ignore[attr-defined]
        return vec / (np.linalg.norm(vec) or 1.0)

    return embed


def resample_to_16k(samples: np.ndarray, rate: int = SAMPLE_RATE) -> np.ndarray:
    if rate == EMBED_RATE or samples.size == 0:
        return samples.astype(np.float32)
    n_out = int(round(samples.size * EMBED_RATE / rate))
    x_old = np.arange(samples.size) / rate
    x_new = np.arange(n_out) / EMBED_RATE
    return np.interp(x_new, x_old, samples).astype(np.float32)


def loudest_part(samples: np.ndarray) -> np.ndarray:
    """The frames near the clip's peak level, joined."""
    frames = samples[: samples.size // LOUD_FRAME * LOUD_FRAME].reshape(-1, LOUD_FRAME)
    if len(frames) < 3:
        return samples
    level = np.sqrt(np.mean(np.square(frames), axis=1))
    level = np.convolve(level, np.ones(3) / 3, "same")
    return frames[level >= LOUD_SHARE * level.max()].reshape(-1)


@dataclass
class VoiceProfile:
    embedding: np.ndarray
    seconds: float
    model: str = MODEL_NAME

    @property
    def active(self) -> bool:
        return self.seconds >= ENROLL_SEC

    def learn(self, embedding: np.ndarray, seconds: float) -> None:
        weight = min(self.seconds, MAX_WEIGHT_SEC)
        merged = self.embedding * weight + embedding * seconds
        self.embedding = merged / (np.linalg.norm(merged) or 1.0)
        self.seconds += seconds


def clean_stretches(
    words: Sequence[float], rejected: Sequence[float]
) -> list[tuple[float, float]]:
    """TASK-4226: the sound of the caller's words, clear of any other voice.

    ``words`` were let in and ``rejected`` turned away; both are word times.
    """
    stretches: list[tuple[float, float]] = []
    for at in sorted(words):
        if any(abs(at - other) < NEAR_REJECTED_SEC for other in rejected):
            continue
        start, end = at - WORD_WINDOW_BEFORE_SEC, at + WORD_WINDOW_AFTER_SEC
        if stretches and start <= stretches[-1][1]:
            stretches[-1] = (stretches[-1][0], end)
        else:
            stretches.append((start, end))
    return stretches


class ProfileStore(Protocol):
    def load(self, user_id: str) -> VoiceProfile | None: ...
    def save(self, user_id: str, profile: VoiceProfile) -> None: ...
    def delete(self, user_id: str) -> None: ...


class PostgresProfileStore:
    def _connect(self):
        import psycopg

        from bawthub.tts.settings.store import database_url, libpq_dsn

        return psycopg.connect(libpq_dsn(database_url()), connect_timeout=5)

    def load(self, user_id: str) -> VoiceProfile | None:
        with self._connect() as conn:
            row = conn.execute(
                'SELECT "embedding", "seconds", "model" FROM "VoiceProfile"'
                ' WHERE "userId" = %s',
                (user_id,),
            ).fetchone()
        if row is None or row[2] != MODEL_NAME:
            return None  # a profile from another model doesn't compare
        return VoiceProfile(np.asarray(row[0], dtype=np.float32), float(row[1]))

    def delete(self, user_id: str) -> None:
        with self._connect() as conn:
            conn.execute('DELETE FROM "VoiceProfile" WHERE "userId" = %s', (user_id,))

    def save(self, user_id: str, profile: VoiceProfile) -> None:
        with self._connect() as conn:
            conn.execute(
                'INSERT INTO "VoiceProfile" ("userId", "model", "embedding",'
                ' "seconds", "updatedAt") VALUES (%s, %s, %s, %s, now())'
                ' ON CONFLICT ("userId") DO UPDATE SET "model" = EXCLUDED."model",'
                ' "embedding" = EXCLUDED."embedding",'
                ' "seconds" = EXCLUDED."seconds", "updatedAt" = now()',
                (
                    user_id,
                    profile.model,
                    [float(v) for v in profile.embedding],
                    profile.seconds,
                ),
            )


@dataclass(frozen=True)
class CallerMatch:
    """A word that sounded like the caller, and the sound that showed it."""

    word_sec: float
    window: tuple[float, float]
    clear: bool  # far enough over the threshold to tell from a similar voice


class VoiceFilter:
    """Per-call filter: audio buffer, the caller's profile and the on switch."""

    def __init__(
        self,
        embedder: Embedder | None = None,
        store: ProfileStore | None = None,
        threshold: float | None = None,
    ) -> None:
        self._embedder = embedder
        self._store = store if store is not None else PostgresProfileStore()
        self.threshold = threshold_from_env() if threshold is None else threshold
        self.enabled = True
        self.user_id: str | None = None
        self.profile: VoiceProfile | None = None
        self.match: CallerMatch | None = None
        # True once a word in this call scores as clearly the caller.
        self.confirmed = False
        self._chunks: list[tuple[float, np.ndarray]] = []  # (end_sec, samples)
        self._scores: dict[tuple[int, int], tuple[float, np.ndarray]] = {}
        # TASK-3074: the voiceprints of the caller's last words on this call.
        self._call_vecs: collections.deque[np.ndarray] = collections.deque(
            maxlen=CALL_PRINT_WORDS
        )
        # TASK-3836: what the voice speaking the replies sounds like.
        self._bot_voice: str | None = None
        self._bot_sum: np.ndarray | None = None
        self._bot_sec = 0.0
        self._bot_pending: list[np.ndarray] = []
        self._bot_task: asyncio.Task[None] | None = None
        self._load_task: asyncio.Task[None] | None = None
        self._forget_task: asyncio.Task[None] | None = None
        # Bumped by forget(); work started before a reset is dropped. The lock
        # orders profile learning, saves and deletes, so a delete always lands
        # after any save that began before it.
        self._generation = 0
        self._write_lock = asyncio.Lock()

    @property
    def active(self) -> bool:
        return (
            self.enabled
            and self._embedder is not None
            and self.profile is not None
            and self.profile.active
        )

    def set_user(self, user_id: str) -> None:
        """Load the caller's profile in the background; words pass meanwhile."""
        if user_id == self.user_id:
            return
        self.user_id = user_id
        self.profile = None
        self.confirmed = False
        self._reset_call_print()
        self._load_task = asyncio.create_task(self._load(user_id))

    @property
    def loading(self) -> bool:
        return self._load_task is not None and not self._load_task.done()

    async def wait_loaded(self) -> None:
        if self._load_task is not None:
            await self._load_task

    async def _load(self, user_id: str) -> None:
        if self._embedder is None:
            # The model is read from disk; other calls share this loop.
            self._embedder = await asyncio.to_thread(default_embedder)
        if self._embedder is None:
            return
        try:
            profile = await asyncio.to_thread(self._store.load, user_id)
        except Exception as exc:
            logger.warning("Voice profile load failed: %s", exc)
            return
        if self.user_id == user_id:
            self.profile = profile
            logger.info(
                "Voice profile for %s: %s",
                user_id,
                f"{profile.seconds:.0f}s" if profile else "none yet",
            )

    def add_audio(self, end_sec: float, samples: np.ndarray) -> None:
        self._chunks.append((end_sec, samples))
        while self._chunks and self._chunks[0][0] < end_sec - BUFFER_SEC:
            self._chunks.pop(0)

    def buffered_since(self) -> float | None:
        """Input-clock start of the oldest audio still buffered."""
        if not self._chunks:
            return None
        chunk_end, samples = self._chunks[0]
        return chunk_end - samples.size / SAMPLE_RATE

    def audio_between(self, start_sec: float, end_sec: float) -> np.ndarray:
        parts: list[np.ndarray] = []
        first = bisect.bisect_right(self._chunks, start_sec, key=lambda c: c[0])
        for chunk_end, samples in itertools.islice(self._chunks, first, None):
            chunk_start = chunk_end - samples.size / SAMPLE_RATE
            if chunk_start >= end_sec:
                break
            lo = max(0, int(round((start_sec - chunk_start) * SAMPLE_RATE)))
            hi = min(samples.size, int(round((end_sec - chunk_start) * SAMPLE_RATE)))
            parts.append(samples[lo:hi])
        return np.concatenate(parts) if parts else np.zeros(0, np.float32)

    def peak_db(self, start_sec: float, end_sec: float) -> float:
        """The loudest frame, measured as the level gate does but further back."""
        first = bisect.bisect_left(self._chunks, start_sec, key=lambda c: c[0])
        peak = SILENCE_DB
        for chunk_end, samples in itertools.islice(self._chunks, first, None):
            if chunk_end > end_sec:
                break
            peak = max(peak, frame_level_db(samples))
        return peak

    async def _embed(self, samples: np.ndarray) -> np.ndarray:
        assert self._embedder is not None
        return await asyncio.to_thread(self._embedder, resample_to_16k(samples))

    def _reset_call_print(self) -> None:
        self._call_vecs.clear()

    @property
    def call_print(self) -> np.ndarray | None:
        if not self._call_vecs:
            return None
        total = np.sum(self._call_vecs, axis=0)
        return total / (np.linalg.norm(total) or 1.0)

    @property
    def bot_print(self) -> np.ndarray | None:
        if self._bot_sum is None:
            return None
        return self._bot_sum / (np.linalg.norm(self._bot_sum) or 1.0)

    def add_reply_audio(self, voice: str, samples: np.ndarray) -> None:
        """Learn the bot's own voice from the reply audio it is sending."""
        if voice != self._bot_voice:
            self._bot_voice = voice
            self._bot_sum = None
            self._bot_sec = 0.0
            self._bot_pending = []
        if self._embedder is None or not self.enabled:
            return
        if self._bot_sec >= BOT_PRINT_MAX_SEC or samples.size == 0:
            return
        if float(np.sqrt(np.mean(np.square(samples)))) >= BOT_PRINT_MIN_LEVEL:
            self._bot_pending.append(samples)
        if self._bot_task is not None and not self._bot_task.done():
            return
        need = BOT_PRINT_CHUNK_SEC if self._bot_sum is not None else BOT_PRINT_FIRST_SEC
        if sum(c.size for c in self._bot_pending) < need * SAMPLE_RATE:
            return
        audio = np.concatenate(self._bot_pending)
        self._bot_pending = []
        self._bot_task = asyncio.create_task(self._learn_bot(voice, audio))

    async def wait_bot_learned(self) -> None:
        if self._bot_task is not None:
            await self._bot_task

    async def _learn_bot(self, voice: str, audio: np.ndarray) -> None:
        try:
            vec = await self._embed(audio)
        except Exception as exc:  # fail open: no print, no comparison
            logger.warning("Learning the bot's voice failed: %s", exc)
            return
        if voice != self._bot_voice:
            return
        seconds = audio.size / SAMPLE_RATE
        weighted = vec * seconds
        self._bot_sum = weighted if self._bot_sum is None else self._bot_sum + weighted
        self._bot_sec += seconds

    async def _score_audio(
        self, start_sec: float, end_sec: float
    ) -> tuple[float, np.ndarray] | None:
        """How much this audio sounds like the stored profile, and its voiceprint."""
        if not self.active:
            return None
        # Windows a quarter second apart share a score.
        key = (int(round(start_sec * 4)), int(round(end_sec * 4)))
        if key not in self._scores:
            audio = self.audio_between(start_sec, end_sec)
            if audio.size < SAMPLE_RATE // 2:
                return None
            profile = self.profile
            assert profile is not None
            try:
                vec = await self._embed(audio)
            except Exception as exc:  # fail open: the word passes
                logger.warning("Voice filter scoring failed: %s", exc)
                return None
            if self.profile is not profile or not self.active:
                return None  # reset or switched off meanwhile: the word passes
            self._scores[key] = (float(vec @ profile.embedding), vec)
            if len(self._scores) > 256:
                self._scores.pop(next(iter(self._scores)))
        return self._scores[key]

    async def score_over_playback(
        self, start_sec: float, end_sec: float, min_sec: float = 0.5
    ) -> float | None:
        """How much audio mixed with the bot's own echo sounds like the caller.

        0.0 when it sounds much more like the bot. None when there is nothing
        to judge with.
        """
        scores = await self.scores_over_playback(start_sec, end_sec, min_sec)
        if scores is None:
            return None
        score, bot_score = scores
        if bot_score - score < BOT_VOICE_MARGIN:
            return score
        if score >= self.threshold:
            logger.info(
                "The bot's own voice, heard back: score %.2f, caller %.2f",
                bot_score,
                score,
            )
        return min(score, 0.0)

    async def scores_over_playback(
        self, start_sec: float, end_sec: float, min_sec: float = 0.5
    ) -> tuple[float, float] | None:
        """How much audio sounds like the caller, and how much like the bot.

        The bot's is -1.0 until its voice is known. Learns nothing: this audio
        may hold the bot's voice. None when there is nothing to judge with.
        """
        profile = self.profile
        if not self.active or profile is None:
            return None
        audio = self.audio_between(start_sec, end_sec)
        if audio.size < min_sec * SAMPLE_RATE:
            return None
        call = self.call_print
        try:
            vecs = [await self._embed(audio)]
            loud = loudest_part(audio)
            if SAMPLE_RATE // 5 <= loud.size < audio.size:
                vecs.append(await self._embed(loud))
        except Exception as exc:  # fail open
            logger.warning("Voice filter scoring failed: %s", exc)
            return None
        if self.profile is not profile or not self.active:
            return None
        prints = [profile.embedding] + ([call] if call is not None else [])
        score = max(float(v @ p) for v in vecs for p in prints)
        bot = self.bot_print
        return score, -1.0 if bot is None else max(float(v @ bot) for v in vecs)

    async def score_loud_part(self, start_sec: float, end_sec: float) -> float | None:
        """How much only the loudest part sounds like the caller (TASK-3914).

        For a short word far louder than the bot's echo around it. 0.0 when
        that part sounds like the bot; None when there is too little to judge.
        """
        profile = self.profile
        if not self.active or profile is None:
            return None
        loud = loudest_part(self.audio_between(start_sec, end_sec))
        if loud.size < SAMPLE_RATE // 5:
            return None
        call = self.call_print
        try:
            vec = await self._embed(loud)
        except Exception as exc:
            logger.warning("Voice filter scoring failed: %s", exc)
            return None
        if self.profile is not profile or not self.active:
            return None
        prints = [profile.embedding] + ([call] if call is not None else [])
        score = max(float(vec @ p) for p in prints)
        bot = self.bot_print
        if bot is not None and float(vec @ bot) - score >= BOT_VOICE_MARGIN:
            return 0.0
        return score

    async def accept_word(
        self, word_sec: float, sound_end: float | None = None
    ) -> bool:
        """Whether a word is the caller's; ``sound_end`` when silence followed it."""
        self.match = None
        if sound_end is None:
            window = (word_sec - WORD_BEFORE_SEC, word_sec + WORD_AFTER_SEC)
        else:
            window = (sound_end - LAST_WORD_SOUND_SEC, sound_end)
        scored = await self._score_audio(*window)
        if scored is None:
            return True
        # The best match: the stored profile or this call's voiceprint.
        profile_score, vec = scored
        score, call = profile_score, self.call_print
        if call is not None:
            call_score = float(vec @ call)
            score = max(score, call_score - CALL_PRINT_MARGIN)
        else:
            call_score = -1.0
        clear = max(profile_score - LEARN_THRESHOLD, call_score - CALL_LEARN_THRESHOLD)
        if profile_score >= self.threshold or call_score >= CALL_LEARN_THRESHOLD:
            self._call_vecs.append(vec)
        if profile_score >= LEARN_THRESHOLD and not self.confirmed:
            self.confirmed = True
            logger.info("Voice filter: caller confirmed (score %.2f)", score)
        # A profile learned on another audio route (headset vs speakerphone)
        # can score the caller himself under the threshold. Drop words only
        # once this call's audio has clearly matched the profile.
        if self.confirmed and score < self.threshold:
            logger.info(
                "Ignoring another voice: score %.2f < %.2f", score, self.threshold
            )
            return False
        if self.confirmed and score >= self.threshold:
            self.match = CallerMatch(word_sec, window, clear >= 0)
        logger.debug("Voice filter: word accepted (score %.2f)", score)
        return True

    async def caller_throughout(self, start_sec: float, end_sec: float) -> bool:
        """TASK-4115: whether only the caller speaks in this stretch.

        For adding words, so unlike ``accept_word`` it fails closed: no
        profile, too little sound or an error is a no.
        """
        profile = self.profile
        if not self.active or profile is None or end_sec - start_sec < MIN_ENDING_SEC:
            return False
        last = max(start_sec, end_sec - ENDING_WINDOW_SEC)
        starts = [*np.arange(start_sec, last, ENDING_WINDOW_SEC / 2).tolist(), last]
        call, bot = self.call_print, self.bot_print
        for at in starts:
            audio = self.audio_between(at, min(at + ENDING_WINDOW_SEC, end_sec))
            if audio.size < MIN_ENDING_SEC * SAMPLE_RATE:
                return False
            try:
                vec = await self._embed(audio)
            except Exception as exc:
                logger.warning("Voice filter scoring failed: %s", exc)
                return False
            score = float(vec @ profile.embedding)
            if call is not None:
                score = max(score, float(vec @ call) - CALL_PRINT_MARGIN)
            if score < self.threshold or (
                bot is not None and float(vec @ bot) - score >= BOT_VOICE_MARGIN
            ):
                return False
        # Reset or switched off meanwhile.
        return self.profile is profile and self.active

    async def learn_turn(
        self, words: Sequence[float], rejected: Sequence[float]
    ) -> None:
        """Learn from a submitted turn: the words let in, and those turned away."""
        try:
            async with self._write_lock:
                await self._learn_locked(words, rejected)
        except Exception as exc:
            logger.warning("Voice profile learning failed: %s", exc)

    def forget(self) -> None:
        """Drop the caller's voiceprint here and in storage."""
        if self._load_task is not None:
            self._load_task.cancel()  # a late load must not restore it
        self._generation += 1
        self.profile = None
        self.confirmed = False
        self._scores.clear()
        self._reset_call_print()
        user_id = self.user_id
        if not user_id:
            return

        async def delete() -> None:
            try:
                async with self._write_lock:
                    await asyncio.to_thread(self._store.delete, user_id)
            except Exception as exc:
                logger.warning("Voice profile delete failed: %s", exc)

        self._forget_task = asyncio.create_task(delete())

    async def _learn_locked(
        self, words: Sequence[float], rejected: Sequence[float]
    ) -> None:
        generation = self._generation
        user_id = self.user_id
        if not self.enabled or self._embedder is None or not user_id or not words:
            return
        if self.loading:
            return  # don't overwrite a profile we haven't read yet
        recent = [at for at in words if at > max(words) - TURN_MAX_SEC]
        parts = [
            self.audio_between(start, end)
            for start, end in clean_stretches(recent, rejected)
        ]
        audio = np.concatenate(parts) if parts else np.zeros(0, np.float32)
        if audio.size < MIN_TURN_SEC * SAMPLE_RATE:
            return
        step = int(CHUNK_SEC * SAMPLE_RATE)
        chunks = [audio[i : i + step] for i in range(0, audio.size, step)]
        heard = [
            (await self._embed(c), c.size) for c in chunks if c.size >= SAMPLE_RATE
        ]
        if generation != self._generation or not self.enabled:
            return  # reset or switched off while embedding
        if self.profile is not None and self.profile.active:
            # Each part must clearly be the owner: a turn that is mostly theirs
            # can still hold someone else (TASK-4226).
            stored = self.profile.embedding
            heard = [(v, n) for v, n in heard if float(v @ stored) >= LEARN_THRESHOLD]
        if not heard:
            return
        vec = np.mean([v for v, _ in heard], axis=0)
        vec /= np.linalg.norm(vec) or 1.0
        seconds = sum(n for _, n in heard) / SAMPLE_RATE
        if self.profile is None:
            self.profile = VoiceProfile(vec, seconds)
        else:
            self.profile.learn(vec, seconds)
        self._scores.clear()
        await asyncio.to_thread(self._store.save, user_id, self.profile)
