"""A question form's spoken text (TASK-3251)."""

import json

from bawthub.tts.question_speech import spoken_question


def test_question_and_numbered_options() -> None:
    args = {
        "questions": [
            {
                "question": "Which one?",
                "options": [{"label": "Red"}, {"label": " Blue  sky "}],
            }
        ]
    }
    assert (
        spoken_question(args)
        == "Question: Which one? Options: one, Red; two, Blue sky."
    )
    assert spoken_question(json.dumps(args)) == spoken_question(args)


def test_no_options_and_several_questions() -> None:
    args = {
        "questions": [
            {"question": "Anything else"},
            {"question": "Go?", "options": [{"label": "Go"}]},
        ]
    }
    assert (
        spoken_question(args)
        == "Question: Anything else. Question: Go? Options: one, Go."
        " This one needs a tap on the screen."
    )


def test_multi_select_says_it_needs_a_tap() -> None:
    args = {
        "questions": [
            {"question": "Which", "multiSelect": True, "options": [{"label": "A"}]}
        ]
    }
    assert spoken_question(args).endswith(
        "Options: one, A. This one needs a tap on the screen."
    )


def test_unreadable_forms_are_silent() -> None:
    for bad in (
        None,
        "not json",
        {"questions": "x"},
        {"questions": [{"options": []}, 3]},
    ):
        assert spoken_question(bad) == ""
