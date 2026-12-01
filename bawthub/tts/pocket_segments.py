"""Bounded phrase segmentation for an audio-streaming, whole-text TTS engine."""

import re


class PocketTextBuffer:
    """Preserve token boundaries; flush early phrases without inventing filler.

    Timed flushes only release whitespace-terminated words. A partial token is
    retained until another token, punctuation, or EOS completes it.
    """

    def __init__(self, first_chars: int = 40, segment_chars: int = 160):
        self.first_chars = first_chars
        self.segment_chars = segment_chars
        self.pending = ""
        self.first = True

    def add(self, text: str) -> None:
        if len(self.pending) + len(text) > 16000:
            raise ValueError("Pocket text buffer exceeds 16000 characters")
        self.pending += text

    def pop(self, *, timed: bool = False, final: bool = False) -> str | None:
        self.pending = self.pending.lstrip()
        if not self.pending.strip():
            self.pending = ""
            return None
        if len(self.pending.split(maxsplit=1)[0]) > 500:
            raise ValueError(
                "Pocket cannot synthesize an unbroken token longer than 500 characters"
            )
        limit = self.first_chars if self.first else self.segment_chars
        # A sentence or clause boundary can start speech before the size limit.
        match = re.search(r"[.!?;:](?:\s|$)", self.pending)
        cut = match.end() if match and match.end() <= limit else 0
        if not cut and len(self.pending) >= limit:
            spaces = list(re.finditer(r"\s+", self.pending[: limit + 1]))
            if spaces:
                cut = spaces[-1].end()
        if not cut and (timed or final):
            if final:
                if len(self.pending) <= 500:
                    cut = len(self.pending)
                else:
                    spaces = list(re.finditer(r"\s+", self.pending[:501]))
                    cut = spaces[-1].end() if spaces else 500
            else:
                spaces = list(re.finditer(r"\s+", self.pending[:501]))
                if spaces:
                    cut = spaces[-1].end()
        if not cut:
            return None
        result, self.pending = self.pending[:cut], self.pending[cut:]
        if not result.strip():
            return None
        self.first = False
        return result
