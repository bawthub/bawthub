"""TASK-4243: digits in a reply, as an English speaker says them."""

import pytest

from bawthub.tts.spoken_numbers import spoken_forms


@pytest.mark.parametrize(
    ("written", "spoken"),
    [
        ("Granite 4.2, 3B.", "Granite four point two, three B."),
        ("costs $3.50 a month", "costs three dollars and fifty cents a month"),
        ("$1 or $0.05", "one dollar or five cents"),
        ("$1,250", "one thousand two hundred fifty dollars"),
        (
            "$3 million, or $2.5B",
            "three million dollars, or two point five billion dollars",
        ),
        ("$20/month", "twenty dollars per month"),
        ("at 7:30 PM", "at seven thirty PM"),
        ("at 7:05pm (or 8:00)", "at seven oh five PM (or eight o'clock)"),
        ("7:00 p.m. sharp", "seven p.m. sharp"),
        ("December 24, 2026.", "December twenty four, twenty twenty six."),
        ("2026-12-24", "December twenty fourth, twenty twenty six"),
        ("in 2005 and 1905", "in two thousand five and nineteen oh five"),
        ("the 1980s", "the nineteen eighties"),
        ("the 3rd and 21st", "the third and twenty first"),
        (
            "128 GB, about 45%",
            "one hundred twenty eight gigabytes, about forty five percent",
        ),
        ("1 GB at 3.8GHz", "one gigabyte at three point eight gigahertz"),
        ("72°F", "seventy two degrees Fahrenheit"),
        ("v0.1.224", "v zero point one point two hundred twenty four"),
        ("GPT-5 on an H100", "GPT five on an H one hundred"),
        ("3-5 days", "three to five days"),
        ("555-0142", "five five five, zero one four two"),
        ("-5 or ~20", "minus five or about twenty"),
        ("#7", "number seven"),
        ("1,000,001", "one million one"),
        ("e.g. this", "for example this"),
        ("**bold** and/or plain — text", "**bold** and/or plain — text"),
        ("...", "..."),
    ],
)
def test_numbers_are_said_in_words(written: str, spoken: str):
    words = written.split()
    said = spoken_forms(words)
    assert " ".join(said) == spoken
    assert len(said) == len(words)


@pytest.mark.parametrize(
    "written",
    [
        "0",
        "$",
        "1.2.3.4",
        "0x1F",
        "3:75",
        "٣",
        "½",
        "10²",
        "9" * 40,
        "1/0",
        "5-",
        "--5",
    ],
)
def test_odd_tokens_never_fail(written: str):
    assert all(spoken_forms([written, "x"]))
