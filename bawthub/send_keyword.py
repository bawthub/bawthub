"""TASK-4094: the phrase that sends a call message, for callers who don't want a
pause to send it.

It counts only as the last words heard. Speech engines differ in case,
punctuation and word breaks and mishear a letter now and then, so the letters
are compared rather than the text. The browser applies the same rule to Edit and
queued messages (frontend/src/app/spokenKeyword.ts); both are tested against
tests/send_keyword_cases.json.
"""

from __future__ import annotations

import re
import unicodedata

_WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*")
_SENTENCE_END = re.compile(r"[.!?…。！？]")
# "Draft the email and send it" is an instruction. Only a new sentence makes
# the phrase stand on its own after one of these.
_RUNS_ON = frozenset(
    "and or then to not don't didn't can't please "
    "i i'll i've you we we'll we've he she they who".split()
)
# One wrong letter is forgiven for this many letters of the keyword.
_LETTERS_PER_SLIP = 6


def _letters(text: str) -> str:
    plain = unicodedata.normalize("NFKD", text.replace("’", "'")).casefold()
    return "".join(c for c in plain if c.isalnum())


def _sounds_like(heard: str, wanted: str) -> bool:
    if heard == wanted:
        return True
    if len(heard) != len(wanted) or heard[0] != wanted[0]:
        return False
    slips = sum(a != b for a, b in zip(heard, wanted, strict=True))
    return slips <= len(wanted) // _LETTERS_PER_SLIP


def usable(keyword: str) -> bool:
    return bool(_letters(keyword))


def take_send_keyword(text: str, keyword: str) -> str | None:
    """``text`` without its closing ``keyword``; None when it doesn't end so."""
    wanted = _letters(keyword)
    if not wanted:
        return None
    heard = list(_WORD.finditer(text))
    count = len(_WORD.findall(keyword))
    # The engine may split or join the words ("sendit").
    for size in (count, count - 1, count + 1):
        if not 1 <= size <= len(heard):
            continue
        tail = heard[-size:]
        if not _sounds_like("".join(_letters(w.group()) for w in tail), wanted):
            continue
        # "Did you send? It broke" is two sentences, not the phrase.
        if _SENTENCE_END.search(text[tail[0].start() : tail[-1].end()]):
            continue
        if size < len(heard):
            before = heard[-size - 1]
            gap = text[before.end() : tail[0].start()]
            word = before.group().replace("’", "'").casefold()
            if word in _RUNS_ON and not _SENTENCE_END.search(gap):
                continue
        return text[: tail[0].start()].rstrip().rstrip(",;:-–—").rstrip()
    return None
