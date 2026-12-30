"""TASK-3252: re-read finished speech with the names the speaker uses.

The live recognizer shows words while the caller talks but doesn't know the
installation's names, so "Fable" arrives as "Babel". When an utterance ends
(a call turn, or a dictation stop), its audio goes once to the Whisper
service's ``/api/transcribe`` with a prompt of the installation's vocabulary
(llm-bawt ``/v1/llm/speech-vocabulary``: the user's own terms, bot names and
model names) plus the end of the last reply.

Whisper reads at most 30 s at once, so long speech is read in windows cut at
pauses, most of them while the caller is still talking (``ReadAhead``,
TASK-4151); only the last one is waited for.

In a call, only re-read words spoken where the live recognizer accepted words
are kept, so a bystander the voice filter dropped stays dropped. The one
exception is an ending the live recognizer missed (TASK-4115), added only when
the call confirms the caller spoke it (``missing_ending``). Anything
slow, failed, switched off or implausible keeps the live words: this pass can
only improve a message. It needs the GPU ``stt-final`` service or
the CPU STT service's own Whisper re-read (TASK-3527)
(``BAWTHUB_STT_FINAL_URL``); installs without it are unchanged. llm-bawt's
``stt_final_pass_enabled`` setting switches it off at run time.

Each pass logs whether it changed the words, and each skipped one why; never
the words themselves.
"""

from __future__ import annotations

import asyncio
import difflib
import logging
import os
import re
import time
from collections.abc import Awaitable, Callable, Collection, Sequence
from dataclasses import dataclass
from typing import NamedTuple

import httpx
import msgpack
import numpy as np

from bawthub.connections import service_headers
from bawthub.llm_client import FAILURES, request_json

logger = logging.getLogger(__name__)

FINAL_URL = os.environ.get("BAWTHUB_STT_FINAL_URL", "").rstrip("/")
TRANSCRIBE_ROUTE = "/api/transcribe"
SETTINGS_ROUTE = "/v1/llm/speech-vocabulary"

# TASK-3527: a CPU re-read (Whisper on a laptop) needs longer than the GPU.
TIMEOUT_SEC = float(os.environ.get("BAWTHUB_STT_FINAL_TIMEOUT_SEC") or 2.0)
# Dictation waits on this before its stop timer gives up on ``done``.
DICTATION_TIMEOUT_SEC = float(
    os.environ.get("BAWTHUB_STT_FINAL_DICTATION_TIMEOUT_SEC") or 1.5
)
SETTINGS_TIMEOUT_SEC = 1.5
SETTINGS_TTL_SEC = 60.0
SAMPLE_RATE = 24000
# Audio before the first live word: the live word time trails speech onset.
LEAD_SEC = 0.6
# TASK-4583: the live words are junk when the re-read has at least this many
# words, and they share no more of them, and of its letters, than this.
MISHEARD_MIN_WORDS = 3
MISHEARD_SHARED = 0.25
MISHEARD_SIMILARITY = 0.5
# One Whisper window.
MAX_CLIP_SEC = 28.0
# TASK-4151: longer speech is cut at a pause into windows at least this long
# (short ones give Whisper too little context).
MIN_WINDOW_SEC = 12.0
# A pause: this long, and this much quieter than the speech around it.
CUT_PAUSE_SEC = 0.3
CUT_PAUSE_LEVEL = 0.12
# How often speech is checked for a place to cut.
CUT_CHECK_SEC = 0.5
# Nobody is waiting for a window read while the caller talks.
READ_AHEAD_TIMEOUT_SEC = 15.0
# All the checks of whose voice re-read phrases are in, together.
CONFIRM_SEC = 1.0
# A window with no live word in it, or this soon after it (live word times trail
# the speech), holds no speech of the caller's.
WINDOW_WORD_SEC = 1.0
# A replacement must be spoken this close to the live words it replaces.
SPAN_MATCH_SEC = 0.8
# A replacement may differ by one word from what it replaces ("a dictation"
# for "addiction", "Fable" for "fay bull"). TASK-4151: a bigger difference
# ("And I need you to" for "Any YouTube") is taken when the caller's own voice
# is confirmed over it, or in a complete dictation re-read.
MAX_SPAN_WORD_CHANGE = 1
# Such a replacement much shorter than the live words may be a partial re-read.
MIN_SPAN_LENGTH = 0.5
# A replacement with more words must spell nearly the same letters, and
# better than any one-for-one window: "a dictation" splits "addiction", but
# "Claude go" is a name plus a word the live text never had (a bystander the
# voice filter rejected), so only "Claude" is taken.
SPLIT_MIN_SIMILARITY = 0.75
# TASK-3331: dictation's live recognizer can run several words together into
# one ("Tolkaden" for "Tell Cade and"). Dictation has no bystander to add, so
# a replacement there may have this many more words when its letters are
# still recognisably the live ones.
MAX_DICTATION_MERGE_WORDS = 2
MERGE_MIN_SIMILARITY = 0.6
# TASK-3331: Whisper writes commas where the speaker didn't pause ("Tell,
# Caid, and Rivet"). A comma is kept only before a pause at least this long.
COMMA_MIN_PAUSE_SEC = 0.25
REPLY_CONTEXT_CHARS = 200
# Dictation's live recognizer sometimes misses the first word ("turn on
# dictation" streams as "on dictation"). The re-read may restore up to this
# many words before the first live word, spoken at the very start of the clip.
MAX_LEADING_WORDS = 2
LEADING_WORD_SEC = 1.5
# TASK-3800: dictation takes the whole re-read when the share of words it has
# in common with the live text is below this (measured: 76% of words wrong on
# noisy clips with the merge alone, under half that with this).
TRUST_REREAD_BELOW = 0.9
# Below this the live words are too wrong to veto a negation or a name-like word.
LIVE_UNRELIABLE_BELOW = 0.5
# A re-read much shorter than the live text may have stopped early.
MIN_REREAD_LENGTH = 0.6
# When the live words are unreliable they may hold nearby voices the re-read
# rightly left out. A good live text cut off here would still agree by more
# than LIVE_UNRELIABLE_BELOW, so it never reaches this looser limit.
MIN_REREAD_LENGTH_UNRELIABLE = 0.35
# A shorter phrase says too little about whether the live words are bad.
MIN_TRUST_WORDS = 6
# TASK-4115: a missed ending carries on from the live words within this long.
ENDING_GAP_SEC = 1.5
NEGATIONS = frozenset(
    {
        "not",
        "no",
        "never",
        "nothing",
        "nobody",
        "none",
        "neither",
        "nor",
        "cannot",
        "without",
        "nope",
        "nah",
        "dont",
        "doesnt",
        "didnt",
        "cant",
        "wont",
        "isnt",
        "arent",
        "wasnt",
        "werent",
        "havent",
        "hasnt",
        "hadnt",
        "shouldnt",
        "wouldnt",
        "couldnt",
        "aint",
    }
)


class Span(NamedTuple):
    """A stretch of the input audio, in seconds."""

    start: float
    end: float


@dataclass(frozen=True)
class Settings:
    enabled: bool
    words: tuple[str, ...]


_settings: tuple[float, Settings] | None = None
_failing = False


def configured() -> bool:
    """This install runs the GPU final-pass service."""
    return bool(FINAL_URL)


def build_prompt(vocabulary: Sequence[str], last_reply: str) -> str:
    """Whisper keeps the end of a long prompt, so the glossary goes last."""
    reply = " ".join(last_reply.split())[-REPLY_CONTEXT_CHARS:]
    glossary = f"Glossary: {', '.join(vocabulary)}." if vocabulary else ""
    return " ".join(p for p in (reply, glossary) if p)


def _key(word: str) -> str:
    return "".join(c for c in word.casefold() if c.isalnum() or c == "'").replace(
        "'", ""
    )


def _keys(text: str) -> list[str]:
    return [k for w in text.split() if (k := _key(w))]


def same_words(a: str, b: str) -> bool:
    """Equal but for case and punctuation."""
    return _keys(a) == _keys(b)


def goes_on_from(longer: str, text: str) -> bool:
    """The words of ``text``, and then more."""
    more, words = _keys(longer), _keys(text)
    return len(more) > len(words) and more[: len(words)] == words


def _is_negation(word: str) -> bool:
    w = word.casefold().strip('.,!?;:"')
    return w.endswith("n't") or _key(w) in NEGATIONS


def select_text(
    words: Sequence[dict],
    live_text: str,
    clip_start_sec: float = 0.0,
    live_word_secs: Sequence[float] | None = None,
    names: Sequence[str] = (),
    *,
    complete: bool = True,
    confirmed: Collection[Span] = (),
    contested: list[Span] | None = None,
) -> str | None:
    """The live words with the re-read's corrections, or None to keep them.

    Dictation takes a complete re-read whole when the two disagree a lot
    (``_trust_reread``). Otherwise, and always in a call,
    the re-read only ever *replaces* live words: the two word sequences are
    aligned, matching words take the re-read's spelling and punctuation, and
    a differing span takes the re-read's words ("babel" becomes "Fable").
    Words only the re-read has (a bystander the voice filter dropped, or a
    hallucination) are never added, except in dictation the opening word or
    two the live pass clipped ("Turn" in "Turn on dictation"), and live words it lacks are kept, so a
    partial re-read can't drop "do not". A span with a negation keeps its
    live words, and so does one holding a vocabulary name from ``names``
    that the re-read doesn't spell. In a call (``live_word_secs``), a replacement must also be
    spoken where its live words were accepted.

    TASK-4151: in a call, a span the re-read words very differently keeps its
    live words, and one it has an extra word in is replaced without that word.
    Both are added to ``contested``; pass them back in ``confirmed``
    once the caller's voice is confirmed over them. ``complete`` is False when
    part of the audio couldn't be re-read.
    """
    live = live_text.split()
    if not live or (live_word_secs is not None and len(live_word_secs) != len(live)):
        return None
    heard: list[tuple[str, float]] = []
    # Indexes into ``heard`` of words the re-read gave no duration (end <=
    # start): words it wrote but couldn't place in the audio.
    unplaced: set[int] = set()
    pauses: list[int] = []
    ends: list[str] = []
    stops: list[float] = []
    for word in words:
        text = str(word.get("text") or "").strip()
        try:
            at = clip_start_sec + float(word["start"])
        except (KeyError, TypeError, ValueError):
            continue
        if text and _key(text):
            try:
                if float(word["end"]) <= float(word["start"]):
                    unplaced.add(len(heard))
            except (KeyError, TypeError, ValueError):
                pass
            if text.endswith(","):
                pauses.append(len(heard))
                ends.append(str(word.get("end")))
            heard.append((text, at))
            try:
                stops.append(clip_start_sec + float(word["end"]))
            except (KeyError, TypeError, ValueError):
                stops.append(at)
    # Drop a comma followed by no real pause (TASK-3331).
    for idx, end in zip(pauses, ends, strict=True):
        try:
            gap = heard[idx + 1][1] - (clip_start_sec + float(end))
        except (IndexError, TypeError, ValueError):
            continue
        if gap < COMMA_MIN_PAUSE_SEC:
            heard[idx] = (heard[idx][0][:-1], heard[idx][1])
    if not heard:
        return None
    matcher = difflib.SequenceMatcher(
        a=[_key(w) for w in live], b=[_key(t) for t, _ in heard], autojunk=False
    )
    keys = name_keys(names)
    opcodes = matcher.get_opcodes()
    if live_word_secs is None:
        opcodes = _split_leading_insert(opcodes, live, heard, clip_start_sec, unplaced)
    # Live names the re-read heard as a plain word ("ask Scout" re-read as
    # "I'll scout"): it misread the name as another part of speech, so the
    # words it changed right beside the name are suspect too. Only a
    # vocabulary name counts: the live recognizer capitalizes ordinary words
    # too ("Have Codex Review Spark is changed"), and those mustn't block
    # the re-read's fix beside them ("Sparky's change").
    misread_names = {
        i
        for op, i1, i2, j1, j2 in opcodes
        if op == "equal"
        for i, (t, _) in zip(range(i1, i2), heard[j1:j2], strict=False)
        if _is_live_name(live, i) and t.islower() and _name_key(live[i], keys)
    }
    if (
        live_word_secs is None
        and complete
        and not unplaced
        and not misread_names
        and _trust_reread(live, heard, opcodes, matcher.ratio(), keys)
    ):
        return " ".join(t for t, _ in heard)
    complete_or_call = complete or live_word_secs is not None
    out: list[str] = []
    for op, i1, i2, j1, j2 in opcodes:
        span = live[i1:i2]
        if op == "equal":
            # Same word: the re-read's spelling, unless it lowercases a name
            # the live words capitalized ("ask Scout" stays "Scout").
            for i, (t, _) in zip(range(i1, i2), heard[j1:j2], strict=False):
                out.append(live[i] if i in misread_names else t)
        elif (
            op == "replace"
            and i2 not in misread_names
            and i1 - 1 not in misread_names
            and not _loses_live_name(live, i1, i2, heard[j1:j2], keys)
            and (
                new := _replacement(
                    span,
                    heard[j1:j2],
                    live_word_secs[i1:i2] if live_word_secs else None,
                    merge_ok=_merge_ok(i1, j1, j2, heard, clip_start_sec, unplaced),
                )
            )
        ):
            # TASK-4599: ``new`` leaves a word out when the live text ran two
            # together ("Witches bigger" for "Which is bigger"). In a call it
            # may be a bystander's, so the caller's voice decides.
            if (
                len(new) < j2 - j1
                and _merge_ok(i1, j1, j2, heard, clip_start_sec, unplaced)
                and _replaceable(
                    span,
                    heard[j1:j2],
                    live_word_secs[i1:i2] if live_word_secs else None,
                )
            ):
                at = Span(heard[j1][1], stops[j2 - 1])
                if live_word_secs is None or at in confirmed:
                    new = [t for t, _ in heard[j1:j2]]
                elif contested is not None:
                    contested.append(at)
            out.extend(new)
        elif (
            op in ("replace", "insert")
            and complete_or_call
            and i2 not in misread_names
            and i1 - 1 not in misread_names
            and not unplaced.intersection(range(j1, j2))
            and not _loses_live_name(live, i1, i2, heard[j1:j2], keys)
            and _rewordable(live, i1, i2, heard[j1:j2], live_word_secs)
        ):
            at = Span(heard[j1][1], stops[j2 - 1])
            if live_word_secs is None or at in confirmed:
                out.extend(t for t, _ in heard[j1:j2])
            else:
                if contested is not None:
                    contested.append(at)
                out.extend(span)
        elif (
            op == "insert"
            and i1 == 0
            and live_word_secs is None
            and j2 - j1 <= MAX_LEADING_WORDS
            and heard[j1][1] - clip_start_sec <= LEADING_WORD_SEC
            and not unplaced.intersection(range(j1, j2 + 1))
        ):
            # Dictation only (no voice filter, so no rejected bystander): the
            # live pass clipped the opening word(s) the re-read heard. An
            # opener Whisper invented ("Please turn", "The Fable") leaves a
            # zero-length word in it or right after it; a clipped real word
            # doesn't (TASK-3252 replay: the only 2 of 638 words).
            out.extend(t for t, _ in heard[j1:j2])
        else:  # delete, insert, or a replacement that isn't safe
            out.extend(span)
    return " ".join(out)


def _rewordable(
    live: Sequence[str],
    i1: int,
    i2: int,
    new: Sequence[tuple[str, float]],
    live_word_secs: Sequence[float] | None,
) -> bool:
    """TASK-4151: whether ``live[i1:i2]`` may become a very different phrase.

    The live recognizer can garble a whole phrase ("Any YouTube" for "And I
    need you to") or skip a few words mid-sentence. The words before the first
    and after the last live word have their own, stricter rules.
    """
    if i1 == i2 and (i1 == 0 or i2 == len(live)):
        return False
    if len(live) < MIN_TRUST_WORDS or len(new) < MIN_SPAN_LENGTH * (i2 - i1):
        return False
    if any(_is_negation(w) for w in live[i1:i2]) != any(
        _is_negation(t) for t, _ in new
    ):
        return False
    if live_word_secs is None:
        return True
    # Where his words were accepted: this span's own, or those either side of
    # words that were skipped.
    around = live_word_secs[i1:i2] or live_word_secs[i1 - 1 : i2 + 1]
    lo, hi = min(around) - SPAN_MATCH_SEC, max(around) + SPAN_MATCH_SEC
    return all(lo <= at <= hi for _, at in new)


def _trust_reread(
    live: Sequence[str],
    heard: Sequence[tuple[str, float]],
    opcodes: Sequence[tuple[str, int, int, int, int]],
    agreement: float,
    keys: frozenset[str],
) -> bool:
    """TASK-3800: dictation takes the whole re-read when the two disagree.

    Correcting live words span by span only works when most of them are
    right. From a laptop or noisy microphone they often aren't, and the merge
    then kept the bad words over a good re-read. Dictation has no bystander
    to add, so a complete re-read replaces the lot. While the live words are
    still half right they keep a say: a changed negation or a lost name goes
    back to the span-by-span merge.
    """
    if len(live) < MIN_TRUST_WORDS or agreement >= TRUST_REREAD_BELOW:
        return False
    unreliable = agreement < LIVE_UNRELIABLE_BELOW
    shortest = MIN_REREAD_LENGTH_UNRELIABLE if unreliable else MIN_REREAD_LENGTH
    if len(heard) < shortest * len(live):
        return False
    texts = [t for t, _ in heard]
    if not names_in(live, keys) <= names_in(texts, keys):
        return False
    if unreliable:
        return True
    if sum(map(_is_negation, live)) != sum(map(_is_negation, texts)):
        return False
    return not any(
        op != "equal" and _loses_live_name(live, i1, i2, heard[j1:j2], keys)
        for op, i1, i2, j1, j2 in opcodes
    )


def _split_leading_insert(
    opcodes: Sequence[tuple[str, int, int, int, int]],
    live: Sequence[str],
    heard: Sequence[tuple[str, float]],
    clip_start_sec: float,
    unplaced: set[int],
) -> list[tuple[str, int, int, int, int]]:
    """TASK-3331: split a clipped opener off a first word spelled differently.

    Live "Raid, and Fable" against the re-read's "Tell Rade and Fable"
    aligns as one replacement ("Raid," for "Tell Rade"), which the name
    guard refuses, so the opener "Tell" the live pass clipped was lost with
    it. When the re-read's extra leading words are followed by words that
    sound like the live span, they are a leading insert plus a one-for-one
    replacement, each judged by its own rules.
    """
    if not opcodes or opcodes[0][0] != "replace" or opcodes[0][1] != 0:
        return list(opcodes)
    _, i1, i2, j1, j2 = opcodes[0]
    extra = (j2 - j1) - (i2 - i1)
    if not 1 <= extra <= MAX_LEADING_WORDS:
        return list(opcodes)
    # A genuine split of the live words ("Un mute" for "Unmute") isn't an
    # opener; and an opener its own guards would refuse leaves the whole
    # span to the live words, so the tail can't strip a prefix on its own.
    if "".join(_key(w) for w in live[i1:i2]) == "".join(
        _key(t) for t, _ in heard[j1:j2]
    ) or not (
        heard[j1][1] - clip_start_sec <= LEADING_WORD_SEC
        and not unplaced.intersection(range(j1, j1 + extra + 1))
    ):
        return list(opcodes)
    span = " ".join(_key(w) for w in live[i1:i2])
    tail = " ".join(_key(t) for t, _ in heard[j1 + extra : j2])
    same_sound = [sound_key(w) for w in live[i1:i2]] == [
        sound_key(t) for t, _ in heard[j1 + extra : j2]
    ]
    close = difflib.SequenceMatcher(a=span, b=tail).ratio() >= SPLIT_MIN_SIMILARITY
    if not (same_sound or close):
        return list(opcodes)
    return [
        ("insert", 0, 0, j1, j1 + extra),
        ("replace", i1, i2, j1 + extra, j2),
        *opcodes[1:],
    ]


_PRONOUN_I = frozenset({"i", "im", "ill", "ive", "id"})

# TASK-3324: spelling patterns that sound alike, rewritten to one form so a
# vocabulary name and its common spelling ("Raid"/"Rade") share
# a sound key. Order matters: longer patterns first.
_SOUND_RULES: tuple[tuple[str, str], ...] = (
    (r"ph", "f"),
    (r"ck|q", "k"),
    (r"c(?=[eiy])", "s"),
    (r"c", "k"),
    (r"x", "ks"),
    (r"z", "s"),
    (r"(ai|ay|ey|ei)", "A"),
    (r"y", "i"),
    (r"(.)\1+", r"\1"),
)


def sound_key(word: str) -> str:
    """A rough pronunciation key: "Raid", "Rade" and "Rayd" share one."""
    w = re.sub(r"[^a-z]", "", word.casefold())
    # A final silent e lengthens the vowel before one consonant ("cade").
    w = re.sub(r"a([^aeiouy])e$", r"A\1", w)
    w = re.sub(r"([^aeiouy])e$", r"\1", w) if len(w) > 3 else w
    for pattern, repl in _SOUND_RULES:
        w = re.sub(pattern, repl, w)
    return w


def apply_aliases(text: str, names: Sequence[str]) -> str:
    """Respell a name the recognizers wrote in a common spelling.

    A word capitalized mid-sentence that isn't a vocabulary name but sounds
    exactly like exactly one ("Tell Rade hi" with "Raid" in the
    vocabulary) takes the vocabulary spelling. With no such name in the
    vocabulary, a genuine "Rade" stays.
    """
    by_sound: dict[str, set[str]] = {}
    for n in names:
        # Letters only: sound_key drops digits, so "Rade-2" isn't a "Rade".
        if re.fullmatch(r"[A-Za-z]{3,}", n):
            by_sound.setdefault(sound_key(n), set()).add(n)
    keys = name_keys(names)
    words = text.split()
    for i, word in enumerate(words):
        if not _is_live_name(words, i) or _name_key(word, keys):
            continue
        m = re.match(r"^([\"'(]*)([A-Za-z]+)((?:'s|s'|[^A-Za-z0-9\-])*)$", word)
        if not m:
            continue
        match = by_sound.get(sound_key(m.group(2)), set())
        if len(match) == 1:
            words[i] = m.group(1) + next(iter(match)) + m.group(3)
    return " ".join(words)


def name_keys(names: Sequence[str]) -> frozenset[str]:
    """Match keys for the one-word vocabulary names ("Fold", "adb")."""
    return frozenset(k for n in names if len(n.split()) == 1 and len(k := _key(n)) >= 2)


def _name_key(word: str, keys: frozenset[str]) -> str | None:
    """The vocabulary name ``word`` spells, plural included ("folds")."""
    k = _key(word)
    if k in keys:
        return k
    if k.endswith("s") and k[:-1] in keys:
        return k[:-1]
    return None


def names_in(words: Sequence[str], keys: frozenset[str]) -> set[str]:
    return {k for w in words if (k := _name_key(w, keys))}


def drops_name(before: str, after: str, names: Sequence[str]) -> bool:
    """True when ``after`` lost a vocabulary name ``before`` had."""
    keys = name_keys(names)
    return not names_in(before.split(), keys) <= names_in(after.split(), keys)


def _is_live_name(live: Sequence[str], i: int) -> bool:
    """A word the live recognizer capitalized mid-sentence, so a name."""
    word = live[i].strip("\"'(")
    # A closing quote or bracket after the stop still ends the sentence.
    sentence_start = i == 0 or live[i - 1].rstrip("\"')]”’").endswith((".", "?", "!"))
    if sentence_start or _key(word) in _PRONOUN_I:
        return False
    return any(c.isupper() for c in word)


def _loses_live_name(
    live: Sequence[str],
    i1: int,
    i2: int,
    new: Sequence[tuple[str, float]],
    keys: frozenset[str] = frozenset(),
) -> bool:
    """True when the live words hold a name the re-read spells as plain words.

    A live word that spells a vocabulary name ("fold", "folds", "ADB") stays
    unless the re-read spells a vocabulary name there too ("code" may still
    become "Codex"). Otherwise, the live recognizer
    capitalizing a word mid-sentence means it recognized a name ("AdGuard and
    Unraid"); a re-read without the name in its glossary can turn that into
    common words ("add garden on raid"). A re-read that spells any name of
    its own ("Nix" to "Nyx") still replaces it; "I" and "I'll" aren't names.
    """
    texts = [t for t, _ in new]
    if names_in(live[i1:i2], keys) and not names_in(texts, keys):
        return True
    if any(any(c.isupper() for c in t) and _key(t) not in _PRONOUN_I for t in texts):
        return False
    return any(_is_live_name(live, i) for i in range(i1, i2))


def _merge_ok(
    i1: int,
    j1: int,
    j2: int,
    heard: Sequence[tuple[str, float]],
    clip_start_sec: float,
    unplaced: set[int],
) -> bool:
    """Whether a dictation merge's extra words pass the opener guards.

    Codex review cmxpnpe86: a merge at the very start adds words before the
    first live word, so it is held to the clipped-opener rules (spoken in
    the first LEADING_WORD_SEC, no zero-length word in or right after it);
    otherwise "Uninstall it" could become "Go and install it". A zero-length
    word anywhere in a merge marks it as invented.
    """
    if unplaced.intersection(range(j1, j2 + 1)):
        return False
    return i1 != 0 or heard[j1][1] - clip_start_sec <= LEADING_WORD_SEC


def _replacement(
    span: Sequence[str],
    new: Sequence[tuple[str, float]],
    span_secs: Sequence[float] | None,
    *,
    merge_ok: bool = False,
) -> list[str] | None:
    """The re-read words to put in place of ``span``, or None to keep it."""
    extra = len(new) - len(span)
    if (
        merge_ok
        and span_secs is None
        and 1 < extra <= MAX_DICTATION_MERGE_WORDS
        and _letter_similarity(span, [t for t, _ in new]) >= MERGE_MIN_SIMILARITY
    ):
        return [t for t, _ in new] if _replaceable(span, new, span_secs) else None
    if abs(extra) > MAX_SPAN_WORD_CHANGE:
        return None
    if len(new) > len(span):
        # Either a split of the live words, or the live words plus one the
        # live text never had. The split wins only if it spells the live
        # letters better than the best same-length window does.
        at = _best_window(span, [t for t, _ in new])
        if at is not None:
            new = new[at : at + len(span)]
    if not _replaceable(span, new, span_secs):
        return None
    return [t for t, _ in new]


def _best_window(span: Sequence[str], new: Sequence[str]) -> int | None:
    """Where in ``new`` the words of ``span`` are, or None if it is all of it."""
    scores = [
        _letter_similarity(span, new[k : k + len(span)])
        for k in range(len(new) - len(span) + 1)
    ]
    split = _letter_similarity(span, new)
    if split >= SPLIT_MIN_SIMILARITY and split > max(scores):
        return None
    return scores.index(max(scores))


def _replaceable(
    span: Sequence[str],
    new: Sequence[tuple[str, float]],
    span_secs: Sequence[float] | None,
) -> bool:
    if any(_is_negation(w) for w in span) != any(_is_negation(t) for t, _ in new):
        return False
    if span_secs is None:
        return True
    lo, hi = min(span_secs) - SPAN_MATCH_SEC, max(span_secs) + SPAN_MATCH_SEC
    return all(lo <= at <= hi for _, at in new)


@dataclass(frozen=True)
class Ending:
    """Words the re-read has after the last live word (input-clock times)."""

    text: str
    spans: tuple[tuple[float, float], ...]


# Whether the caller spoke these stretches of the input audio. The flag is True
# for words between ones already accepted as theirs, False for an ending.
ConfirmSpoken = Callable[[Sequence[tuple[float, float]], bool], Awaitable[bool]]


def missing_ending(
    words: Sequence[dict],
    live_text: str,
    clip_start_sec: float,
    live_word_secs: Sequence[float],
) -> Ending | None:
    """TASK-4115: what was said after the live recognizer went quiet.

    It sometimes stops writing mid-sentence ("The sharp smell of"). The rest
    may as well be somebody else talking, so the caller of this must confirm
    whose voice it is before adding it.
    """
    live = live_text.split()
    if not live or len(live_word_secs) != len(live):
        return None
    heard: list[tuple[str, float, float]] = []
    for word in words:
        text = str(word.get("text") or "").strip()
        try:
            start, end = float(word["start"]), float(word["end"])
        except (KeyError, TypeError, ValueError):
            continue
        if _key(text):
            heard.append((text, clip_start_sec + start, clip_start_sec + end))
    opcodes = difflib.SequenceMatcher(
        a=[_key(w) for w in live], b=[_key(t) for t, _, _ in heard], autojunk=False
    ).get_opcodes()
    op, i1, i2, j1, j2 = opcodes[-1]
    if op not in ("insert", "replace") or j2 - j1 <= i2 - i1:
        return None
    if op == "replace":
        # A live word misheard just before the gap: the ending starts after it.
        at = _best_window(live[i1:i2], [t for t, _, _ in heard[j1:j2]])
        if at is None:  # "addiction" re-read as "a dictation": nothing missing
            return None
        j1 += at + (i2 - i1)
    rest = heard[j1:]
    if not rest:
        return None
    ending = "".join(_key(t) for t, _, _ in rest)
    if (
        # A word it couldn't place in the audio is one it made up.
        any(end <= start for _, start, end in rest)
        or rest[0][1] - live_word_secs[-1] > ENDING_GAP_SEC
        # "tomorrow" re-read as "to -morrow": nothing is missing.
        or "".join(_key(w) for w in live).endswith(ending)
    ):
        return None
    return Ending(
        " ".join(t for t, _, _ in rest), tuple((start, end) for _, start, end in rest)
    )


def misheard(words: Sequence[dict], live_text: str) -> bool:
    """TASK-4583: the live words are junk, not a reading of this speech.

    A recognizer that has stopped hearing can still give a word or two ("BO"
    for a six-second question). A bad reading keeps far more of the sentence.
    """
    heard: list[str] = []
    for word in words:
        text = _key(str(word.get("text") or ""))
        try:
            if text and float(word["end"]) > float(word["start"]):
                heard.append(text)
        except (KeyError, TypeError, ValueError):
            continue
    live = [key for w in live_text.split() if (key := _key(w))]
    if len(heard) < MISHEARD_MIN_WORDS:
        return False
    shared = sum(
        m.size
        for m in difflib.SequenceMatcher(
            a=live, b=heard, autojunk=False
        ).get_matching_blocks()
    )
    return (
        shared <= len(heard) * MISHEARD_SHARED
        and _letter_similarity(live, heard) < MISHEARD_SIMILARITY
    )


def _letter_similarity(a: Sequence[str], b: Sequence[str]) -> float:
    return difflib.SequenceMatcher(
        a="".join(_key(w) for w in a), b="".join(_key(w) for w in b), autojunk=False
    ).ratio()


async def settings() -> Settings:
    """On/off and vocabulary from llm-bawt, cached briefly.

    When llm-bawt can't answer, the last answer stands (on, with no names,
    before the first one).
    """
    global _settings
    now = time.monotonic()
    if _settings is not None and now - _settings[0] < SETTINGS_TTL_SEC:
        return _settings[1]
    try:
        data = await request_json(
            "GET",
            SETTINGS_ROUTE,
            deadline=SETTINGS_TIMEOUT_SEC,
            headers=service_headers(),
        )
        raw = data.get("words")
        words = (
            tuple(w for w in raw if isinstance(w, str) and w)
            if isinstance(raw, list)
            else ()
        )
        current = Settings(enabled=data.get("enabled") is not False, words=words)
    except (*FAILURES, AttributeError) as exc:
        logger.info("speech final-pass settings unavailable: %s", type(exc).__name__)
        current = _settings[1] if _settings is not None else Settings(True, ())
        # Ask again soon, not on every utterance.
        _settings = (now - SETTINGS_TTL_SEC + 15.0, current)
        return current
    _settings = (now, current)
    return current


async def transcribe(
    audio: np.ndarray, prompt: str, timeout_sec: float = TIMEOUT_SEC
) -> list[dict] | None:
    """Words with clip-relative times from the Whisper service, or None."""
    body = msgpack.packb(
        {"audio": audio.astype("<f4").tobytes(), "prompt": prompt}, use_bin_type=True
    )
    try:
        async with asyncio.timeout(timeout_sec):
            async with httpx.AsyncClient(timeout=timeout_sec) as client:
                res = await client.post(
                    f"{FINAL_URL}{TRANSCRIBE_ROUTE}",
                    content=body,
                    headers={"Content-Type": "application/msgpack"},
                )
        res.raise_for_status()
        words = res.json().get("words")
    except (httpx.HTTPError, ValueError, TimeoutError, AttributeError) as exc:
        _note_failure(type(exc).__name__)
        return None
    if not isinstance(words, list):
        _note_failure("bad reply")
        return None
    _note_recovery()
    return [w for w in words if isinstance(w, dict)]


def _note_failure(reason: str) -> None:
    global _failing
    if not _failing:
        logger.warning(
            "Final speech pass unavailable (%s); live words are sent as heard", reason
        )
    _failing = True


def _note_recovery() -> None:
    global _failing
    if _failing:
        logger.info("Final speech pass is back")
    _failing = False


def skipped(source: str, reason: str, seconds: float) -> None:
    """TASK-4151: say so whenever finished speech goes without a re-read."""
    logger.info(
        "Final speech pass skipped (%s): %s, %.1fs of audio", source, reason, seconds
    )


def find_cut(audio: np.ndarray, *, force: bool = False) -> int | None:
    """Where to end a window: the quietest pause after ``MIN_WINDOW_SEC``.

    None while there is no pause, unless ``force`` takes the quietest spot.
    """
    frame = SAMPLE_RATE // 50
    frames = audio[: audio.size // frame * frame].reshape(-1, frame)
    width = round(CUT_PAUSE_SEC * 50)
    first = round(MIN_WINDOW_SEC * 50)
    if len(frames) < first + width:
        return None
    level = np.sqrt(np.mean(np.square(frames), axis=1))
    spoken = float(np.percentile(level, 90))
    # The loudest frame of every pause-long stretch from ``first`` on.
    peaks = np.lib.stride_tricks.sliding_window_view(level[first:], width).max(axis=1)
    at = int(np.argmin(peaks))
    if not force and peaks[at] > CUT_PAUSE_LEVEL * spoken:
        return None
    return (first + at + width // 2) * frame


class ReadAhead:
    """TASK-4151: re-reads speech of any length, window by window.

    ``advance`` runs as audio arrives and reads each finished window in the
    background; ``finish`` reads what is left. Windows go one at a time: the
    speech service refuses a second request while it is busy.
    """

    def __init__(
        self,
        audio_between: Callable[[float, float], np.ndarray],
        start_sec: float,
        last_reply: str = "",
    ) -> None:
        self._audio_between = audio_between
        self.last_reply = last_reply
        self.start_sec = start_sec
        # Audio up to here is read or being read.
        self._cut_sec = start_sec
        self._checked_sec = start_sec
        self._tasks: list[asyncio.Task[bool]] = []
        # Re-read words, timed on the input clock.
        self.words: list[dict] = []
        # One request at a time, shared with every ``fork``.
        self._service = asyncio.Lock()

    def fork(self) -> ReadAhead | None:
        """TASK-4250: a copy to ``finish`` early while this one stays as it is,
        in case the caller talks on. None while a window is still being read."""
        if any(not task.done() for task in self._tasks):
            return None
        copy = ReadAhead(self._audio_between, self.start_sec, self.last_reply)
        copy._cut_sec = self._cut_sec
        copy._tasks = list(self._tasks)
        copy.words = list(self.words)
        copy._service = self._service
        return copy

    def advance(self, now_sec: float, word_secs: Sequence[float]) -> None:
        """Start reading a window if one has ended; cheap enough per frame."""
        if (
            now_sec - self._cut_sec < MIN_WINDOW_SEC + CUT_PAUSE_SEC
            or now_sec - self._checked_sec < CUT_CHECK_SEC
        ):
            return
        self._checked_sec = now_sec
        audio = self._audio_between(self._cut_sec, now_sec)
        force = now_sec - self._cut_sec >= MAX_CLIP_SEC - 1.0
        cut = self._find_cut(audio, word_secs, force=force)
        if cut is not None:
            self._start(audio[:cut], word_secs, READ_AHEAD_TIMEOUT_SEC)

    def _find_cut(
        self, audio: np.ndarray, word_secs: Sequence[float], *, force: bool
    ) -> int | None:
        """A pause the caller has talked on after, so none is left with only
        the silence that follows the last word."""
        last = word_secs[-1] - LEAD_SEC - self._cut_sec if word_secs else 0.0
        cut = find_cut(audio[: max(0, round(last * SAMPLE_RATE))], force=force)
        # Silent since soon after the last cut: end the window anyway.
        return find_cut(audio, force=True) if cut is None and force else cut

    def _start(
        self, audio: np.ndarray, word_secs: Sequence[float], timeout_sec: float
    ) -> None:
        start = self._cut_sec
        self._cut_sec = start + audio.size / SAMPLE_RATE
        if not any(start <= at <= self._cut_sec + WINDOW_WORD_SEC for at in word_secs):
            return  # Silence, where Whisper makes words up.
        before = self._tasks[-1] if self._tasks else None
        self._tasks.append(
            asyncio.create_task(self._read(before, audio, start, timeout_sec))
        )

    async def _read(
        self,
        before: asyncio.Task[bool] | None,
        audio: np.ndarray,
        start: float,
        timeout_sec: float,
    ) -> bool:
        if before is not None:
            await before
        current = await settings()
        if not current.enabled:
            return False
        # A later window carries on from the words before it.
        context = " ".join(str(w.get("text") or "") for w in self.words)
        async with self._service:
            words = await transcribe(
                audio,
                build_prompt(current.words, context or self.last_reply),
                timeout_sec,
            )
        for word in words or ():
            try:
                self.words.append(
                    {
                        "text": word["text"],
                        "start": start + float(word["start"]),
                        "end": start + float(word["end"]),
                    }
                )
            except (KeyError, TypeError, ValueError):
                continue
        return words is not None

    async def finish(
        self, end_sec: float, word_secs: Sequence[float], timeout_sec: float
    ) -> bool:
        """Read up to ``end_sec``; True when every window was read."""
        audio = self._audio_between(self._cut_sec, end_sec)
        while audio.size > MAX_CLIP_SEC * SAMPLE_RATE:
            window = audio[: int(MAX_CLIP_SEC * SAMPLE_RATE)]
            cut = self._find_cut(window, word_secs, force=True) or window.size
            self._start(window[:cut], word_secs, timeout_sec)
            audio = audio[cut:]
        if audio.size:
            self._start(audio, word_secs, timeout_sec)
        if not self._tasks:
            return False
        done, waiting = await asyncio.wait(self._tasks, timeout=timeout_sec)
        for task in waiting:
            task.cancel()
        return not waiting and all(
            not t.cancelled() and t.exception() is None and t.result() for t in done
        )

    def close(self) -> None:
        for task in self._tasks:
            task.cancel()


async def _confirm(spans: Sequence[Span], confirm_spoken: ConfirmSpoken) -> set[Span]:
    """The stretches found to be the caller's voice within ``CONFIRM_SEC``."""
    checks = {asyncio.ensure_future(confirm_spoken([s], True)): s for s in spans}
    if not checks:
        return set()
    done, waiting = await asyncio.wait(checks, timeout=CONFIRM_SEC)
    for check in waiting:
        check.cancel()
    return {checks[c] for c in done if c.exception() is None and c.result()}


async def reread(
    ahead: ReadAhead,
    live_text: str,
    *,
    source: str,
    end_sec: float,
    word_secs: Sequence[float],
    timeout_sec: float = TIMEOUT_SEC,
    confirm_spoken: ConfirmSpoken | None = None,
) -> str | None:
    """The better reading of the speech in ``ahead``, or None to keep ``live_text``.

    A call passes ``confirm_spoken``: its live words went through the voice
    filter, so words the re-read has instead need the caller's voice too.
    Without it (dictation) there is no bystander to keep out.
    """
    if not configured() or not live_text.strip():
        return None
    seconds = end_sec - ahead.start_sec
    current = await settings()
    if not current.enabled:
        skipped(source, "switched off", seconds)
        return None
    started = time.monotonic()
    complete = await ahead.finish(end_sec, word_secs, timeout_sec)
    words = list(ahead.words)
    if not words:
        skipped(source, "nothing came back from the speech service", seconds)
        return None
    if not complete:
        logger.info(
            "Final speech pass (%s): part of %.1fs could not be re-read",
            source,
            seconds,
        )
    in_call = word_secs if confirm_spoken is not None else None
    # Dictation judges its opening words by how early they are in the clip.
    contested: list[Span] = []
    clip_words = [
        {
            **w,
            "start": w["start"] - ahead.start_sec,
            "end": w["end"] - ahead.start_sec,
        }
        for w in words
    ]

    def select(confirmed: Collection[Span] = ()) -> str | None:
        contested.clear()
        return select_text(
            clip_words,
            live_text,
            ahead.start_sec,
            in_call,
            current.words,
            complete=complete,
            confirmed=confirmed,
            contested=contested,
        )

    final = select()
    if confirm_spoken is not None:
        confirmed = await _confirm(contested, confirm_spoken)
        if confirmed:
            final = select(confirmed)
        ending = missing_ending(clip_words, live_text, ahead.start_sec, word_secs)
        # A confirmed phrase at the end already has its last words in ``final``.
        if ending is not None and any(
            at.start <= ending.spans[0][0] and ending.spans[-1][1] <= at.end
            for at in confirmed
        ):
            ending = None
        if ending is not None and await confirm_spoken(ending.spans, False):
            start = final or live_text.strip()
            if ending.text[0].islower():
                start = start.rstrip(".")
            final = f"{start} {ending.text}"
            logger.info(
                "Added %d words the live recognizer missed at the end",
                len(ending.spans),
            )
    aliased = apply_aliases(final or live_text, current.words)
    if aliased != (final or live_text):
        final = aliased
    better = final if final and final != live_text else None
    # Never the words: the call may be in a private conversation (TASK-4030).
    logger.info(
        "Final speech pass (%s, %.1fs of audio, %.2fs): %s",
        source,
        seconds,
        time.monotonic() - started,
        "changed the words" if better else "kept the live words",
    )
    return better
