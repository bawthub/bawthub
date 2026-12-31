"""When a pause means the speaker is done, for calls and dictation alike."""

import re

from bawthub.constants import (
    MIN_SILENCE_BEFORE_PAUSE_SEC,
    MIN_SILENCE_INCOMPLETE_SEC,
    MIN_SILENCE_UNFINISHED_SEC,
    MIN_SPEECH_SEC,
    MIN_SPEECH_WORDS,
    PAUSE_THRESHOLD,
    SHORT_TURN_WORDS,
    VOICE_WITHOUT_WORDS_MAX_SEC,
)

_CLOSERS = "\"'’”)]"
_PUNCTUATION = re.compile(r"[.?!,;:…]")

# English words that always lead on to another one. Only sure ones: "to", "for"
# and "with" do end sentences.
_LEADS_ON = frozenset(
    "a an the and or but because if my your our their every than".split()
)


def has_punctuation(text: str) -> bool:
    return _PUNCTUATION.search(text) is not None


def ends_sentence(word: str) -> bool:
    """True when an ASR word closes a sentence; an ellipsis is a hesitation."""
    word = word.strip().rstrip(_CLOSERS)
    if not word:
        return True  # No word seen: keep the ordinary cut-off.
    if word.endswith(("...", "…")):
        return False
    return word.endswith((".", "?", "!"))


def leaves_unfinished(words: str) -> bool:
    """TASK-4142: True when the last word heard can't end a sentence."""
    said = words.lower().split()
    if not said or ends_sentence(said[-1]):
        return False
    return said[-1].strip(_CLOSERS + ",;:.…") in _LEADS_ON


def silence_to_end(
    last_word: str, *, word_count: int, speech_sec: float, punctuates: bool
) -> float | None:
    """Seconds without a word that end the turn; None when too little was said.

    TASK-298: a single stray word or blip can't end a turn on its own.
    """
    if word_count < MIN_SPEECH_WORDS or speech_sec < MIN_SPEECH_SEC:
        return None
    if leaves_unfinished(last_word):
        return MIN_SILENCE_UNFINISHED_SEC
    if not punctuates or (
        ends_sentence(last_word)
        # TASK-2963: Moshi puts a full stop on a mid-sentence breath,
        # so a turn of a word or two ("I.") waits the longer silence.
        and word_count >= SHORT_TURN_WORDS
    ):
        return MIN_SILENCE_BEFORE_PAUSE_SEC
    return MIN_SILENCE_INCOMPLETE_SEC


def is_pause(pause_score: float, quiet_sec: float, needed_sec: float) -> bool:
    """Both a high pause score and real silence (TASK-298), so the gaps between
    words don't chop one utterance into many."""
    return pause_score > PAUSE_THRESHOLD and quiet_sec >= needed_sec


def may_still_write(quiet_sec: float, needed_sec: float) -> bool:
    """TASK-4142: the recognizer can go quiet on speech the mic still hears, so
    a voice heard now keeps the turn open for this much longer."""
    return quiet_sec < needed_sec + VOICE_WITHOUT_WORDS_MAX_SEC
