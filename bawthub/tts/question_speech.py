"""Spoken form of an ``AskUserQuestion`` form (TASK-3251).

With Speak responses on, or during a call, a bot's question form was silent:
the user heard the reply, then had to look at the screen and read the picker.
Both speakers (chat voice and the live call) read the form with this text, so
a question sounds the same wherever it is spoken.
"""

from __future__ import annotations

import json
from typing import Any

QUESTION_TOOL = "AskUserQuestion"
_NUMBERS = (
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
)


def _number(index: int) -> str:
    return _NUMBERS[index] if index < len(_NUMBERS) else str(index + 1)


def _sentence(text: str) -> str:
    text = " ".join(text.split())
    return text if not text or text[-1] in ".?!" else f"{text}."


def spoken_question(arguments: Any) -> str:
    """``Question: … Options: one, Yes; two, No.`` for each question, or ``""``.

    ``arguments`` is the tool input, as a dict or its JSON string. Anything
    unreadable gives an empty string, so a bad form never breaks speech.
    """
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except ValueError:
            return ""
    questions = arguments.get("questions") if isinstance(arguments, dict) else None
    if not isinstance(questions, list):
        return ""
    parts: list[str] = []
    # TASK-3268: only one single-select question can be answered by voice.
    needs_tap = len(questions) > 1
    for item in questions:
        if not isinstance(item, dict):
            continue
        question = item.get("question")
        if not isinstance(question, str) or not question.strip():
            continue
        labels = [
            " ".join(option["label"].split())
            for option in item.get("options") or []
            if isinstance(option, dict)
            and isinstance(option.get("label"), str)
            and option["label"].strip()
        ]
        needs_tap = needs_tap or bool(item.get("multiSelect"))
        spoken = f"Question: {_sentence(question)}"
        if labels:
            choices = "; ".join(
                f"{_number(i)}, {label}" for i, label in enumerate(labels)
            )
            spoken += f" Options: {_sentence(choices)}"
        parts.append(spoken)
    if parts and needs_tap:
        parts.append("This one needs a tap on the screen.")
    return " ".join(parts)


__all__ = ["QUESTION_TOOL", "spoken_question"]
