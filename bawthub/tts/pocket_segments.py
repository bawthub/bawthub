"""Phrase segmentation and joins for an audio-streaming, whole-text TTS engine.

Pocket speaks each request as a finished utterance: it ends the phrase and pads
it with up to a second of silence. So text is cut only where a speaker would
pause, and the padding at each cut is replaced by a pause of natural length.
"""

import re

import numpy as np

# The longest text sent in one request; only a sentence with no break in it at
# all gets this far, and only past it is one cut between two words.
MAX_REQUEST_CHARS = 500
# A comma this early ("Yes,") isn't worth its own request.
MIN_CLAUSE_CHARS = 12

_CLOSERS = "\"'”’)\\]*_"
_SENTENCE = re.compile(rf"[.!?…][{_CLOSERS}]*\s+|\s*\n\s*")
_SENTENCE_AT_END = re.compile(rf"(?<!\d)[.!?…][{_CLOSERS}]*$")
_CLAUSE = re.compile(rf"[;:][{_CLOSERS}]*\s+|\s[-–]\s+|\s*—\s*")
_COMMA = re.compile(rf",[{_CLOSERS}]*\s+")
# A full stop that doesn't end a sentence: a title or abbreviation, an initial,
# or a list number.
_NOT_AN_END = re.compile(
    r"(?:\b(?:mr|mrs|ms|dr|prof|vs|e\.g|i\.e)|(?:^|\s)[A-HJ-Z]"
    r"|(?:^|[.!?:\n])\s*\d+)\.\s*$",
    re.IGNORECASE,
)

# Pause between two pieces, matching the ones Pocket makes inside a request.
SENTENCE_PAUSE_S = 0.40
CLAUSE_PAUSE_S = 0.28
COMMA_PAUSE_S = 0.20
WORD_PAUSE_S = 0.0


def pause_after(text: str) -> float:
    """The pause a speaker makes between ``text`` and what follows it."""
    core = text.rstrip().rstrip("\"'”’)]*_")
    if text.endswith("\n") or core.endswith((".", "!", "?", "…")):
        return SENTENCE_PAUSE_S
    if core.endswith((";", ":", "-", "–", "—")):
        return CLAUSE_PAUSE_S
    return COMMA_PAUSE_S if core.endswith(",") else WORD_PAUSE_S


class PocketTextBuffer:
    """Preserve token boundaries; release whole sentences, else whole clauses.

    ``timed`` means speech is needed now: an unfinished sentence may then be cut
    at a clause break or comma, but never between two words. A reply that stops
    mid-sentence gets its EOS from ``SegmentedTTS``.
    """

    def __init__(self, segment_chars: int = 180):
        self.segment_chars = segment_chars
        self.pending = ""

    def add(self, text: str) -> None:
        if len(self.pending) + len(text) > 16000:
            raise ValueError("Pocket text buffer exceeds 16000 characters")
        self.pending += text

    def pop(self, *, timed: bool = False, final: bool = False) -> str | None:
        self.pending = self.pending.lstrip()
        if not self.pending:
            return None
        if len(self.pending.split(maxsplit=1)[0]) > MAX_REQUEST_CHARS:
            raise ValueError(
                "Pocket cannot synthesize an unbroken token longer than 500 characters"
            )
        cut = self._cut(timed=timed, final=final)
        if not cut:
            return None
        result, self.pending = self.pending[:cut], self.pending[cut:]
        return result

    def _cut(self, *, timed: bool, final: bool) -> int:
        text = self.pending
        if final and len(text) <= self.segment_chars:
            return len(text)
        ends = [
            m.end()
            for m in _SENTENCE.finditer(text)
            if not _NOT_AN_END.search(text[: m.end()])
        ]
        if final or (
            timed and _SENTENCE_AT_END.search(text) and not _NOT_AN_END.search(text)
        ):
            ends.append(len(text))
        # As many finished sentences as fit: the pauses inside are Pocket's own.
        fitting = [end for end in ends if end <= self.segment_chars]
        if fitting:
            return fitting[-1]
        # One sentence, unfinished or too long. Pocket would split a long one at
        # a comma itself, with a full gap, so split it here.
        too_long = len(text) > self.segment_chars
        if not timed and not too_long:
            return 0
        sentence = text[: ends[0]] if ends else text
        for pattern in (_CLAUSE, _COMMA):
            cuts = [m.end() for m in pattern.finditer(sentence)]
            fitting = [c for c in cuts if MIN_CLAUSE_CHARS <= c <= self.segment_chars]
            if fitting:
                return fitting[-1]
        # No break to use: say the sentence whole, waiting for its end.
        if ends and ends[0] <= MAX_REQUEST_CHARS:
            return ends[0]
        if len(text) <= MAX_REQUEST_CHARS:
            return 0
        spaces = [m.end() for m in re.finditer(r"\s+", text[: MAX_REQUEST_CHARS + 1])]
        return spaces[-1] if spaces else MAX_REQUEST_CHARS


class SilenceTrimmer:
    """Drops the silence around one request's speech as its audio streams in.

    Quiet inside the speech is held until the speech resumes, then kept.
    """

    WINDOW = 480  # 20 ms at 24 kHz
    # Loudness (RMS) of a window. A breath before the first word stays below
    # START; the soft end of a last word ("this") stays above KEEP.
    START = 0.006
    KEEP = 0.003
    LEAD = 960  # 40 ms, for a soft first consonant
    TAIL = 1920  # 80 ms, for the last word's decay

    def __init__(self) -> None:
        self.started = False
        self._held = np.zeros(0, dtype=np.float32)
        self._scanned = 0  # samples of _held already found quiet

    def feed(self, pcm: np.ndarray) -> np.ndarray:
        """The audio that can be played now."""
        self._held = np.concatenate([self._held, pcm])
        count = (len(self._held) - self._scanned) // self.WINDOW
        stop = self._scanned + count * self.WINDOW
        windows = self._held[self._scanned : stop].reshape(count, self.WINDOW)
        rms = np.sqrt(np.mean(windows**2, axis=1))
        begin = 0
        if not self.started:
            onset = np.flatnonzero(rms > self.START)
            if not onset.size:
                self._scanned = stop
                return self._held[:0]
            self.started = True
            begin = max(0, self._scanned + int(onset[0]) * self.WINDOW - self.LEAD)
        spoken = np.flatnonzero(rms > self.KEEP)
        if not spoken.size:
            self._scanned = stop
            return self._held[:0]
        end = self._scanned + (int(spoken[-1]) + 1) * self.WINDOW
        speech, self._held = self._held[begin:end], self._held[end:]
        self._scanned = stop - end
        return speech

    def finish(self) -> np.ndarray:
        """The decay of the last word, or everything if it was all quiet."""
        if not self.started or len(self._held) <= self.TAIL:
            return self._held
        return self._held[: self.TAIL] * np.linspace(1, 0, self.TAIL, dtype=np.float32)


# What the trimmer itself leaves around a join, part of the pause above.
JOIN_KEPT_S = (SilenceTrimmer.LEAD + SilenceTrimmer.TAIL) / 24000
