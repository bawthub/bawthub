"""Numbers as an English speaker says them (TASK-4243).

Bots write "Granite 4.2" and "$3.50", which is what the chat shows. An engine
that misreads digits is sent these forms instead. Each written word keeps its
own spoken form, so word timings can still name the word on screen.
"""

import re

_ONES = (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen "
    "fourteen fifteen sixteen seventeen eighteen nineteen"
).split()
_TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split()
_SCALES = ("", " thousand", " million", " billion", " trillion")
_MONTHS = (
    "January February March April May June July August September October November "
    "December"
).split()
_ORDINALS = {
    "one": "first",
    "two": "second",
    "three": "third",
    "five": "fifth",
    "eight": "eighth",
    "nine": "ninth",
    "twelve": "twelfth",
}
_CURRENCIES = {
    "$": ("dollar", "dollars", "cent", "cents"),
    "€": ("euro", "euros", "cent", "cents"),
    "£": ("pound", "pounds", "penny", "pence"),
}
_AMOUNTS = {"k": "thousand", "m": "million", "b": "billion", "t": "trillion"}
_AMOUNT_WORDS = frozenset(("hundred", "thousand", "million", "billion", "trillion"))
# Units an engine garbles, said in full after a number. Case matters: MB, not mb.
_UNITS = {
    "KB": "kilobyte",
    "MB": "megabyte",
    "GB": "gigabyte",
    "TB": "terabyte",
    "Hz": "hertz",
    "kHz": "kilohertz",
    "MHz": "megahertz",
    "GHz": "gigahertz",
    "ms": "millisecond",
    "mm": "millimeter",
    "cm": "centimeter",
    "km": "kilometer",
    "kg": "kilogram",
    "mph": "miles per hour",
    "°": "degree",
    "°F": "degrees Fahrenheit",
    "°C": "degrees Celsius",
}
_ABBREVIATIONS = {"e.g.": "for example", "i.e.": "that is", "vs.": "versus"}

_WORD = re.compile(r"(?P<open>[(\[\"'“‘]*)(?P<core>.*?)(?P<close>[.,!?;:…)\]\"'”’]*)")
_NUMBER = r"\d{1,3}(?:,\d{3})+|\d+"
_PLAIN = re.compile(rf"(?P<whole>{_NUMBER})(?:\.(?P<part>\d+))?")
_MONEY = re.compile(
    rf"(?P<sign>[$€£])(?P<whole>{_NUMBER})(?:\.(?P<part>\d+))?(?P<amount>[kKmMbBtT])?"
)
_TIME = re.compile(r"(?P<hour>[01]?\d|2[0-3]):(?P<minute>[0-5]\d)(?P<half>[aApP][mM])?")
_DATE = re.compile(r"(?P<year>\d{4})-(?P<month>0[1-9]|1[0-2])-(?P<day>[0-2]\d|3[01])")
_RANGE = re.compile(
    r"(?P<low>[$€£]?\d[\d,.]*)[-–](?P<high>[$€£]?\d[\d,.]*)(?P<rest>\D*)"
)
_DIGIT_GROUPS = re.compile(r"\d+(?:-\d+)+")
_ORDINAL = re.compile(rf"(?P<whole>{_NUMBER})(?:st|nd|rd|th)")
_DECADE = re.compile(r"(?P<whole>\d+)['’]?s")
_VERSION = re.compile(r"\d+(?:\.\d+){2,}")
_WITH_UNIT = re.compile(rf"(?P<number>(?:{_NUMBER})(?:\.\d+)?)(?P<unit>[A-Za-z°]+)")
_LEAD = {"-": "minus ", "−": "minus ", "+": "plus ", "~": "about ", "#": "number "}


def _cardinal(n: int) -> str:
    if n < 20:
        return _ONES[n]
    if n < 100:
        tens, ones = divmod(n, 10)
        return _TENS[tens - 2] + (f" {_ONES[ones]}" if ones else "")
    if n < 1000:
        hundreds, rest = divmod(n, 100)
        return f"{_ONES[hundreds]} hundred" + (f" {_cardinal(rest)}" if rest else "")
    groups: list[str] = []
    for scale in _SCALES:
        n, group = divmod(n, 1000)
        if group:
            groups.append(_cardinal(group) + scale)
    return " ".join(reversed(groups))


def _digits(text: str) -> str:
    return " ".join(_ONES[int(d)] for d in text)


def _year(n: int) -> str:
    """1905 as "nineteen oh five", 2026 as "twenty twenty six"."""
    century, rest = divmod(n, 100)
    if century % 10 == 0 and rest < 10:
        return _cardinal(n)
    if not rest:
        return f"{_cardinal(century)} hundred"
    return f"{_cardinal(century)} {'oh ' if rest < 10 else ''}{_cardinal(rest)}"


def _whole(text: str) -> str:
    n = text.replace(",", "")
    if (len(n) > 1 and n[0] == "0") or len(n) > 15 or (n == text and len(n) > 7):
        return _digits(n)  # an ID or a phone number, not a quantity
    if n == text and 1100 <= int(n) <= 2099:
        return _year(int(n))
    return _cardinal(int(n))


def _decimal(whole: str, part: str | None) -> str:
    return _whole(whole) + (f" point {_digits(part)}" if part else "")


def _ordinal(n: int) -> str:
    head, _, last = _cardinal(n).rpartition(" ")
    if last in _ORDINALS:
        last = _ORDINALS[last]
    else:
        last = f"{last[:-1]}ieth" if last.endswith("y") else f"{last}th"
    return f"{head} {last}".strip()


def _plural(words: str) -> str:
    if words.endswith("y"):
        return f"{words[:-1]}ies"
    return words + ("es" if words.endswith("x") else "s")


def _unit(unit: str, number: str) -> str:
    said = _UNITS[unit]
    if " " in said or said.endswith("hertz") or number == "1":
        return said
    return f"{said}s"


def _money(m: re.Match[str], *, scaled: bool) -> str:
    """``scaled``: "million" follows as its own word and takes the currency."""
    one, many, cent, cents = _CURRENCIES[m["sign"]]
    whole, part, amount = m["whole"], m["part"], m["amount"]
    if scaled:
        return _decimal(whole, part)
    if amount:
        return f"{_decimal(whole, part)} {_AMOUNTS[amount.lower()]} {many}"
    n = int(whole.replace(",", ""))
    if part is None or len(part) != 2:
        return f"{_decimal(whole, part)} {one if n == 1 and not part else many}"
    small = int(part)
    said = [f"{_cardinal(n)} {one if n == 1 else many}"] if n or not small else []
    if small:
        said.append(f"{_cardinal(small)} {cent if small == 1 else cents}")
    return " and ".join(said)


def _core(text: str, following: str) -> str:
    """How ``text`` is said; ``following`` is the next word, unpunctuated."""
    if m := _PLAIN.fullmatch(text):
        return _decimal(m["whole"], m["part"])
    if m := _MONEY.fullmatch(text):
        return _money(m, scaled=following.lower() in _AMOUNT_WORDS)
    if text.endswith("%") and (m := _PLAIN.fullmatch(text[:-1])):
        return f"{_decimal(m['whole'], m['part'])} percent"
    if m := _TIME.fullmatch(text):
        half = m["half"]
        said = _cardinal(int(m["hour"]))
        if m["minute"] != "00":
            oh = "oh " if m["minute"][0] == "0" else ""
            said += f" {oh}{_cardinal(int(m['minute']))}"
        elif not half and following.replace(".", "").lower() not in ("am", "pm"):
            said += " o'clock" if 1 <= int(m["hour"]) <= 12 else " hundred"
        return f"{said} {half.upper()}" if half else said
    if m := _DATE.fullmatch(text):
        month = _MONTHS[int(m["month"]) - 1]
        return f"{month} {_ordinal(int(m['day']))}, {_whole(m['year'])}"
    if m := _ORDINAL.fullmatch(text):
        return _ordinal(int(m["whole"].replace(",", "")))
    if m := _DECADE.fullmatch(text):
        return _plural(_whole(m["whole"]))
    if _VERSION.fullmatch(text):
        return " point ".join(_whole(part) for part in text.split("."))
    if (m := _WITH_UNIT.fullmatch(text)) and m["unit"] in _UNITS:
        return f"{_core(m['number'], '')} {_unit(m['unit'], m['number'])}"
    if (m := _RANGE.fullmatch(text)) and _rises(m["low"], m["high"]):
        return f"{_core(m['low'], '')} to {_core(m['high'] + m['rest'], following)}"
    if _DIGIT_GROUPS.fullmatch(text):
        return ", ".join(_digits(group) for group in text.split("-"))
    if text[:1] in _LEAD and len(text) > 1 and (text[1].isdigit() or text[1] in "$€£"):
        return _LEAD[text[0]] + _core(text[1:], following)
    if "/" in text:
        return _slashed(text, following)
    return _mixed(text)


def _rises(low: str, high: str) -> bool:
    """Whether "low-high" reads as a range; 555-0142 and 50-20 don't."""
    a, b = (re.sub(r"[$€£,]", "", side) for side in (low, high))
    try:
        return (
            not re.match(r"0\d", a + " " + b) and b[:1] != "0" and float(a) < float(b)
        )
    except ValueError:
        return False


def _slashed(text: str, following: str) -> str:
    first, *rest = text.split("/")
    said = _core(first, "") if first else ""
    for part in rest:
        # "$20/month", but "12/24" and "and/or" as written.
        per = first[-1:].isdigit() and part.isalpha()
        said += (" per " if per else " slash ") + _core(part, following)
    return said.strip()


def _mixed(text: str) -> str:
    """A name with a number in it: GPT-5, H100, 3B, v0.1."""

    def say(m: re.Match[str]) -> str:
        return f" {_core(m[0], '')} "

    said = re.sub(r"\d+(?:\.\d+)*", say, text)
    said = re.sub(r"(?:(?<=[A-Za-z])-(?= )|(?<= )-(?=[A-Za-z]))", " ", said)
    said = re.sub(r"\s+(?=[%.,;:)])", "", said)
    return " ".join(said.split())


def spoken_forms(words: list[str]) -> list[str]:
    """What to say for each of ``words``, one entry per word."""
    split = [_WORD.fullmatch(word) for word in words]
    cores = [m["core"] if m else word for m, word in zip(split, words, strict=True)]
    said: list[str] = []
    for i, (word, m) in enumerate(zip(words, split, strict=True)):
        before = cores[i - 1] if i else ""
        if word.lower().lstrip("([") in _ABBREVIATIONS:
            said.append(_ABBREVIATIONS[word.lower().lstrip("([")])
        elif m is None:
            said.append(word)
        elif any(c.isdigit() for c in m["core"]):
            following = cores[i + 1] if i + 1 < len(words) else ""
            said.append(m["open"] + _core(m["core"], following) + m["close"])
        elif m["core"] in _UNITS and _PLAIN.fullmatch(before):
            said.append(m["open"] + _unit(m["core"], before) + m["close"])
        elif m["core"].lower() in _AMOUNT_WORDS and _MONEY.fullmatch(before):
            many = _CURRENCIES[before[0]][1]
            said.append(f"{m['open']}{m['core']} {many}{m['close']}")
        else:
            said.append(word)
    return said
