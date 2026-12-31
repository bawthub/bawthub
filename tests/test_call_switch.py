"""TASK-4241: a live call moves to another bot; every word goes to exactly one."""

import asyncio
from collections.abc import AsyncIterator, Callable
from typing import Any

import pytest
import pytest_asyncio

import bawthub.handler as handler_mod
import bawthub.openai_realtime_api_events as ora
from bawthub import call_switch
from bawthub import voice_sessions as sessions_module
from bawthub.call_switch import SwitchRequest, switch_call
from bawthub.call_windows import Call, Page, call_windows
from bawthub.handler import BawtHubHandler
from bawthub.heard_cut import HeardTracker
from bawthub.llm.spoken_answer import last_user_text
from bawthub.page_place import Place
from bawthub.reply import Reply
from bawthub.voice_sessions import voice_sessions

Script = Callable[["Bots", str], AsyncIterator[str]]


class Bots:
    """What each bot was sent, and what it answers."""

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.finished: list[str] = []
        self.answers: dict[str, Script] = {}
        self.moves: list[dict[str, Any]] = []
        self.asked_about: list[str] = []
        # What llm-bawt says of a bot after it was first asked about.
        self.later: dict[str, dict[str, Any]] = {}
        # It turns private while that answer is on its way.
        self.ends_meanwhile = False

    async def ask_to_move(
        self, message_id: str, to: str = "beta", **changes: Any
    ) -> dict[str, Any]:
        fields: dict[str, Any] = {
            "user": "sample",
            "from_bot": "alpha",
            "to_bot": to,
            "message_ids": [message_id],
            "ticket": f"to-{to}",
            "bare_ticket": f"bare-{to}",
            **changes,
        }
        # A request of its own: cutting the bot's reply doesn't take it back.
        moving = asyncio.create_task(switch_call(SwitchRequest(**fields)))
        answer = await asyncio.shield(moving)
        self.moves.append(answer)
        return answer


class FakePage:
    """The caller's page: it answers a switch and keeps what it was told."""

    def __init__(self, handler: BawtHubHandler) -> None:
        self.handler = handler
        self.told: list[Any] = []
        self.words: list[str] = []  # What went to the voice, in order.
        self.answers = True
        self.session_id: str | None = None

    async def run(self) -> None:
        while True:
            event = await self.handler.emit()
            if event is None:
                continue
            self.told.append(event)
            if isinstance(event, ora.BawtHubCallSwitchPrepare) and self.answers:
                self.handler.switch.page_ready(
                    ora.BawtHubCallSwitchReady(
                        switch_id=event.switch_id,
                        voice=f"voice-{event.bot_id}",
                        bot_speed={"beta": 1.2}.get(event.bot_id),
                        session_id=self.session_id,
                    )
                )

    def spoken(self) -> str:
        return "".join(self.words)

    def moves(self) -> list[str]:
        return [e.bot_id for e in self.told if isinstance(e, ora.BawtHubCallSwitched)]


class LiveCall:
    def __init__(self, handler: BawtHubHandler, bots: Bots, page: FakePage) -> None:
        self.handler, self.bots, self.page = handler, bots, page

    async def say(self, words: str) -> None:
        """The caller's words, spoken and sent."""
        await self.handler.add_chat_message_delta(words, "user")
        await self.handler.generate_response()

    async def until(self, done: Callable[[], bool]) -> None:
        async with asyncio.timeout(3):
            while not done():
                await asyncio.sleep(0.005)

    def sent_to(self, bot: str) -> list[str]:
        return [s["text"] for s in self.bots.sent if s["bot"] == bot]


async def _plain(_bots: Bots, _message_id: str) -> AsyncIterator[str]:
    yield "Hello from here. "


async def _moves(bots: Bots, message_id: str) -> AsyncIterator[str]:
    yield "Sure. "
    await bots.ask_to_move(message_id)
    yield "Nobody hears this. "


@pytest_asyncio.fixture
async def call(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[LiveCall]:
    bots = Bots()
    bots.answers = {"alpha": _moves, "beta": _plain}

    class FakeLLM:
        def __init__(self, bot: str, session_id: str | None = None, **_: Any) -> None:
            self.bot, self.session_id = bot, session_id
            self.user_id = "sample"
            self.user_message_id = f"m{len(bots.sent) + 1}"
            self.assistant_message_id = f"a{len(bots.sent) + 1}"
            self.call_handover_ticket: str | None = None
            self.call_pickup_said: str | None = None
            self.request_sent = False
            self.on_sent: Any = None

        async def chat_completion(self, messages: list[dict[str, str]]):
            self.request_sent = True
            if self.on_sent:
                self.on_sent()
            bots.sent.append(
                {
                    "bot": self.bot,
                    "text": last_user_text(messages),
                    "ticket": self.call_handover_ticket,
                    "call_said": self.call_pickup_said,
                    "session": self.session_id,
                }
            )
            async for text in bots.answers[self.bot](bots, self.user_message_id):
                yield text
            bots.finished.append(self.bot)

    async def no_voice(_reply: Reply) -> None:
        return None

    async def profile(bot_id: str) -> dict[str, Any] | None:
        if bot_id == "gone":
            return None
        if bot_id in bots.asked_about and bot_id in bots.later:
            if bots.ends_meanwhile:
                voice_sessions.end_calls_for_bot(bot_id, now_private=True)
            return bots.later[bot_id]
        bots.asked_about.append(bot_id)
        hidden = bot_id == "hidden"
        return {"agent_backend": "x", "tags": ["private"] if hidden else []}

    async def no_prepare() -> None:
        return None

    async def pickup(bot_id: str) -> str:
        return f"{bot_id} picks up. "

    monkeypatch.setattr(handler_mod, "StatelessLLMStream", FakeLLM)
    monkeypatch.setattr(call_switch, "call_bot_profile", profile)
    monkeypatch.setattr(sessions_module, "call_bot_profile", profile)
    monkeypatch.setattr(call_switch, "pickup_line", pickup)
    monkeypatch.setattr(call_switch, "PAGE_ANSWER_SEC", 0.2)
    handler = BawtHubHandler("page")
    monkeypatch.setattr(handler, "start_up_tts", no_voice)
    monkeypatch.setattr(handler, "prepare_voice", no_prepare)
    task = asyncio.current_task()
    assert task is not None
    connection = voice_sessions.connect(task, "page")
    voice_sessions.admit(connection, "alpha", "sample")
    voice_sessions.set_speaker(
        connection, handler.speak_delivered, handler.stop_sending, handler.switch
    )
    page = FakePage(handler)
    add_word = HeardTracker.add_word

    def to_the_voice(heard: HeardTracker, word: str) -> None:
        page.words.append(word)
        add_word(heard, word)

    monkeypatch.setattr(HeardTracker, "add_word", to_the_voice)
    try:
        async with handler:
            await handler.update_session(
                ora.SessionConfig(bot_id="alpha", user_id="sample", voice="voice-alpha")
            )
            running = asyncio.create_task(page.run())
            yield LiveCall(handler, bots, page)
            running.cancel()
    finally:
        voice_sessions.disconnect(connection)


@pytest.mark.asyncio
async def test_the_call_moves_and_the_new_bot_is_heard_unasked(call: LiveCall) -> None:
    """TASK-4754: it may be busy, so the call speaks and the bot is sent nothing."""
    await call.say("Put beta on.")
    await call.until(lambda: "beta picks up." in call.page.spoken())
    await call.until(lambda: not call.handler.turn_in_flight)
    assert call.sent_to("beta") == []
    # The old bot's turn ran to its end, and what it wrote afterwards was not said.
    await call.until(lambda: "alpha" in call.bots.finished)
    assert "Nobody" not in call.page.spoken()
    assert call.page.spoken().startswith("Sure.")
    assert call.bots.moves == [{"moved": True}]
    assert call.page.moves() == ["beta"]
    assert call.handler.speech_rate == 1.2
    assert call.handler.tts_voice == "voice-beta" and call.handler.agent_bot
    assert voice_sessions.calls_with("sample", "beta")
    assert not voice_sessions.calls_with("sample", "alpha")


@pytest.mark.asyncio
async def test_a_bot_that_only_hands_over_sends_no_sound(call: LiveCall) -> None:
    """TASK-4565: phones hold their mic at a call's first sound.

    A silent frame from the old bot used that up before the new one spoke.
    """

    async def only_moves(bots: Bots, message_id: str) -> AsyncIterator[str]:
        await bots.ask_to_move(message_id)
        for nothing in ():
            yield nothing

    call.bots.answers["alpha"] = only_moves
    await call.say("Put beta on.")
    await call.until(lambda: "beta picks up." in call.page.spoken())
    await call.until(lambda: not call.handler.turn_in_flight)
    assert call.page.moves() == ["beta"]
    assert not [e for e in call.page.told if isinstance(e, tuple)]


@pytest.mark.asyncio
async def test_only_the_first_words_to_the_new_bot_carry_the_ticket(
    call: LiveCall,
) -> None:
    await call.say("Put beta on.")
    await call.until(lambda: "beta picks up." in call.page.spoken())
    await call.until(lambda: not call.handler.turn_in_flight)
    await call.say("What's new?")
    await call.until(lambda: "beta" in call.bots.finished)
    await call.until(lambda: not call.handler.turn_in_flight)
    await call.say("And then?")
    await call.until(lambda: len(call.bots.sent) == 3)
    assert call.sent_to("beta") == ["What's new?", "And then?"]
    assert [sent["ticket"] for sent in call.bots.sent[1:]] == ["to-beta", None]
    assert call.bots.sent[1]["call_said"] == "beta picks up. "


@pytest.mark.asyncio
async def test_a_caller_who_talks_first_is_not_talked_over(
    call: LiveCall, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def talks_meanwhile(bot_id: str) -> str:
        await call.handler.add_chat_message_delta("Beta, are you", "user")
        return f"{bot_id} picks up. "

    monkeypatch.setattr(call_switch, "pickup_line", talks_meanwhile)
    await call.say("Put beta on.")
    await call.until(lambda: call.page.moves() == ["beta"])
    await asyncio.sleep(0.05)
    assert "picks up" not in call.page.spoken()
    await call.handler.generate_response()
    await call.until(lambda: len(call.bots.sent) == 2)
    assert call.bots.sent[1]["call_said"] is None  # nobody heard it


@pytest.mark.asyncio
async def test_a_late_line_never_names_a_bot_the_call_has_left(
    call: LiveCall, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The call goes on to gamma, and settles there, while beta's line is fetched."""
    asked, late = asyncio.Event(), asyncio.Event()

    async def slow_for_beta(bot_id: str) -> str:
        if bot_id == "beta":
            asked.set()
            await late.wait()
            return "beta picks up. "
        return ""

    monkeypatch.setattr(call_switch, "pickup_line", slow_for_beta)
    call.handler.switch.pick("beta")
    await asyncio.wait_for(asked.wait(), 3)
    call.handler.switch.pick("gamma")
    await call.until(lambda: call.page.moves() == ["beta", "gamma"])
    await call.until(lambda: not call.handler.switch.pending)
    late.set()
    await asyncio.sleep(0.05)
    assert call.page.spoken() == "" and not call.handler.turn_in_flight
    # Back on beta, that is a move of its own: its line plays once.
    call.handler.switch.pick("beta")
    await call.until(lambda: "beta picks up." in call.page.spoken())
    assert call.page.spoken().count("picks up") == 1


@pytest.mark.asyncio
async def test_a_call_goes_on_without_a_line(
    call: LiveCall, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def none(_bot_id: str) -> str:
        return ""

    monkeypatch.setattr(call_switch, "pickup_line", none)
    await call.say("Put beta on.")
    await call.until(lambda: call.page.moves() == ["beta"])
    await asyncio.sleep(0.05)
    assert not call.handler.turn_in_flight
    await call.say("Hello?")
    await call.until(lambda: call.sent_to("beta") == ["Hello?"])


@pytest.mark.asyncio
async def test_there_and_back(call: LiveCall) -> None:
    await call.say("Put beta on.")
    await call.until(lambda: "beta picks up." in call.page.spoken())
    await call.until(lambda: not call.handler.turn_in_flight)

    async def back(bots: Bots, message_id: str) -> AsyncIterator[str]:
        await bots.ask_to_move(message_id, "alpha", from_bot="beta")
        for nothing in ():
            yield nothing

    call.bots.answers = {"alpha": _plain, "beta": back}
    await call.say("Give me alpha again.")
    await call.until(lambda: "alpha picks up." in call.page.spoken())
    assert call.page.moves() == ["beta", "alpha"]
    assert call.handler.speech_rate is None, "beta's speed stays with beta"
    # A request from before the first move is no reason for another one.
    assert (await call.bots.ask_to_move("m1"))["reason"] == "not_asked"


@pytest.mark.asyncio
async def test_words_said_while_it_moves_go_only_to_the_new_bot(call: LiveCall) -> None:
    call.page.answers = False
    await call.say("Put beta on.")
    await call.until(lambda: call.handler.switch.pending)
    # The caller goes on; the pause that ends it lands before the page answers.
    await call.handler.interrupt_bot()
    sending = asyncio.create_task(call.say("Ask about the porch."))
    await asyncio.sleep(0.02)
    assert len(call.bots.sent) == 1
    [prepare] = [
        e for e in call.page.told if isinstance(e, ora.BawtHubCallSwitchPrepare)
    ]
    call.handler.switch.page_ready(
        ora.BawtHubCallSwitchReady(switch_id=prepare.switch_id, voice=None)
    )
    await sending
    await call.until(lambda: len(call.bots.sent) == 2)
    await call.until(lambda: "beta" in call.bots.finished)
    await asyncio.sleep(0.05)
    assert call.sent_to("alpha") == ["Put beta on."]
    assert call.sent_to("beta") == ["Ask about the porch."]
    assert call.bots.sent[1]["ticket"] == "to-beta"


@pytest.mark.asyncio
async def test_a_typed_message_waits_for_the_new_bot(call: LiveCall) -> None:
    async def moves_while_typing(bots: Bots, message_id: str) -> AsyncIterator[str]:
        yield "Sure. "
        asking = asyncio.create_task(bots.ask_to_move(message_id))
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        await call.handler.receive_text_prompt("Typed line")
        await asking

    call.bots.answers["alpha"] = moves_while_typing
    await call.say("Put beta on.")
    await call.until(lambda: len(call.bots.sent) == 2)
    await asyncio.sleep(0.05)
    assert call.sent_to("alpha") == ["Put beta on."]
    assert call.sent_to("beta") == ["Typed line"]


@pytest.mark.asyncio
async def test_a_page_that_never_answers_leaves_the_call_alone(call: LiveCall) -> None:
    call.page.answers = False
    await call.say("Put beta on.")
    await call.until(lambda: "alpha" in call.bots.finished)
    await call.until(lambda: "hears this" in call.page.spoken())
    assert call.bots.moves == [{"moved": False, "reason": "page_unavailable"}]
    assert call.page.moves() == [] and call.handler.bot_id == "alpha"
    await call.until(lambda: not call.handler.turn_in_flight)
    await call.say("Still there?")
    await call.until(lambda: len(call.sent_to("alpha")) == 2)


@pytest.mark.asyncio
async def test_a_bot_picked_by_hand_gets_the_call_and_says_so(
    call: LiveCall,
) -> None:
    async def long_story(_bots: Bots, _message_id: str) -> AsyncIterator[str]:
        yield "Once upon a time. "
        await asyncio.sleep(0.3)
        yield "The end. "

    call.bots.answers["alpha"] = long_story
    await call.say("Tell me a story.")
    await call.until(lambda: "Once" in call.page.spoken())
    asked = asyncio.get_running_loop().time()
    call.handler.switch.pick("beta")
    await call.until(lambda: call.page.moves() == ["beta"])
    assert asyncio.get_running_loop().time() - asked < 0.25, "not after the story"
    await call.until(lambda: "alpha" in call.bots.finished)
    assert "The end" not in call.page.spoken()
    assert call.handler.tts_voice == "voice-beta"
    await call.until(lambda: "beta picks up." in call.page.spoken())
    await call.until(lambda: not call.handler.turn_in_flight)
    assert call.sent_to("beta") == []
    await call.say("Hello beta.")
    await call.until(lambda: call.sent_to("beta") == ["Hello beta."])
    assert call.bots.sent[-1]["ticket"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("bot", "page_answers", "reason"),
    [
        ("gone", True, "bot_unavailable"),
        ("hidden", True, "bot_unavailable"),
        ("beta", False, "page_unavailable"),
    ],
)
async def test_a_pick_that_cannot_move_the_call_says_why(
    call: LiveCall, bot: str, page_answers: bool, reason: str
) -> None:
    call.handler.open_bots_only = True
    call.page.answers = page_answers
    call.handler.switch.pick(bot)

    def refused() -> list[tuple[str, str]]:
        return [
            (e.bot_id, e.reason)
            for e in call.page.told
            if isinstance(e, ora.BawtHubCallSwitchRefused)
        ]

    await call.until(lambda: bool(refused()))
    assert refused() == [(bot, reason)]
    assert call.handler.bot_id == "alpha" and call.page.moves() == []


@pytest.mark.asyncio
async def test_the_last_of_quick_picks_gets_the_call(call: LiveCall) -> None:
    call.page.answers = False
    call.handler.switch.pick("beta")
    await call.until(lambda: call.handler.switch.pending)
    call.page.answers = True
    call.handler.switch.pick("gamma")
    await call.until(lambda: call.page.moves() == ["gamma"])
    # Picking the call's own bot takes the pick before it back.
    call.page.answers = False
    call.handler.switch.pick("beta")
    await call.until(lambda: call.handler.switch.pending)
    call.handler.switch.pick("gamma")
    await call.until(lambda: not call.handler.switch.pending)
    await asyncio.sleep(0.25)
    assert call.handler.bot_id == "gamma" and call.page.moves() == ["gamma"]
    assert not [
        e for e in call.page.told if isinstance(e, ora.BawtHubCallSwitchRefused)
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"message_ids": ["from-another-bot"]}, "not_asked"),
        ({"message_ids": []}, "not_asked"),
        ({"from_bot": "beta"}, "not_on_call"),
        ({"user": "someone"}, "not_on_call"),
        ({"to_bot": "gone"}, "bot_unavailable"),
    ],
)
async def test_only_the_callers_own_words_move_their_call(
    call: LiveCall, changes: dict[str, Any], reason: str
) -> None:
    call.bots.answers["alpha"] = _plain
    await call.say("Hi.")
    await call.until(lambda: "alpha" in call.bots.finished)
    assert (await call.bots.ask_to_move("m1", **changes))["reason"] == reason
    assert call.page.moves() == []


@pytest.mark.asyncio
async def test_to_anyone_but_an_admin_a_private_bot_is_not_there(
    call: LiveCall,
) -> None:
    call.bots.answers["alpha"] = _plain
    call.handler.open_bots_only = True
    await call.say("Hi.")
    await call.until(lambda: "alpha" in call.bots.finished)
    answer = await call.bots.ask_to_move("m1", to_bot="hidden")
    assert answer == {"moved": False, "reason": "bot_unavailable"}
    assert call.page.moves() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("admin", [False, True])
@pytest.mark.parametrize(
    ("later", "ends_meanwhile"),
    [({"tags": ["private"]}, False), ({}, False), ({"tags": []}, True)],
)
async def test_a_bot_not_known_to_be_open_by_the_move_gets_no_words(
    call: LiveCall, admin: bool, later: dict[str, Any], ends_meanwhile: bool
) -> None:
    """It turned private meanwhile, or llm-bawt can't be asked again."""
    call.bots.ends_meanwhile = ends_meanwhile
    [connection] = voice_sessions.calls_with("sample", "alpha")
    connection.open_bots_only = call.handler.open_bots_only = not admin
    call.bots.later["beta"] = later
    await call.say("Put beta on.")
    await call.until(
        lambda: connection.ended.is_set() or "beta picks" in call.page.spoken()
    )
    await call.until(lambda: not call.handler.switch.pending)
    assert call.bots.moves == [{"moved": True}]  # it was open when they asked
    await asyncio.sleep(0.05)  # a move that went on anyway would show by now
    assert connection.ended.is_set() is not admin
    assert call.page.moves() == (["beta"] if admin else [])
    assert ("beta picks up." in call.page.spoken()) is admin


@pytest.mark.asyncio
async def test_a_delivered_reply_is_no_reason_to_move(call: LiveCall) -> None:
    await call.handler.generate_response(scripted="Another bot's news.")
    await call.until(lambda: not call.handler.turn_in_flight)
    assert not call.handler.switch.asked_in(["m1"])


@pytest.mark.asyncio
@pytest.mark.parametrize("private", ["old", "new"])
async def test_a_private_conversation_passes_no_note(
    call: LiveCall, private: str
) -> None:
    if private == "old":
        call.handler.session_id = "thread-a"
    else:
        call.page.session_id = "thread-b"
    await call.say("Put beta on.")
    await call.until(lambda: "beta picks up." in call.page.spoken())
    await call.until(lambda: not call.handler.turn_in_flight)
    await call.say("Hi beta.")
    await call.until(lambda: len(call.bots.sent) == 2)
    assert call.bots.sent[1]["ticket"] == "bare-beta"
    assert call.bots.sent[1]["session"] == (None if private == "old" else "thread-b")


@pytest.mark.asyncio
async def test_a_bot_picked_by_hand_wins(call: LiveCall) -> None:
    call.page.answers = False
    await call.say("Put beta on.")
    await call.until(lambda: call.handler.switch.pending)
    call.bots.answers["gamma"] = _plain
    await call.handler.update_session(ora.SessionConfig(bot_id="gamma", voice="v"))
    assert not call.handler.switch.pending
    await asyncio.sleep(0.25)
    assert call.handler.bot_id == "gamma" and call.page.moves() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("same_call", [True, False])
async def test_what_was_asked_just_before_the_line_dropped_still_counts(
    call: LiveCall, same_call: bool
) -> None:
    # TASK-4440: the bot asks to move after the page has dialed again.
    call.bots.answers["alpha"] = _plain
    await call.say("Put beta on.")
    await call.until(lambda: "alpha" in call.bots.finished)
    redialed = BawtHubHandler("page")
    resumed = ora.ResumedCall(unsent_text="") if same_call else None
    await redialed.update_session(
        ora.SessionConfig(bot_id="alpha", user_id="sample", resumed=resumed)
    )
    assert redialed.switch.asked_in(["m1"]) is same_call
    assert not BawtHubHandler("another page").switch.asked_in(["m1"])


@pytest.mark.asyncio
async def test_waiting_replies_of_the_old_bot_are_left_to_its_chat(
    call: LiveCall,
) -> None:
    async def busy(bots: Bots, message_id: str) -> AsyncIterator[str]:
        call.handler.speak_delivered("Old bot's news.", 1.0, "turn-1")
        await bots.ask_to_move(message_id)
        for nothing in ():
            yield nothing

    call.bots.answers["alpha"] = busy
    await call.say("Put beta on.")
    await call.until(lambda: "beta picks up." in call.page.spoken())
    await asyncio.sleep(0.3)
    assert "news" not in call.page.spoken()


def test_the_other_windows_hear_which_bot_has_the_call() -> None:
    told: list[dict[str, Any]] = []
    place = Place("desk")
    holder = Page("sample", place, lambda _f: None, page_id="one")
    other = Page("sample", place, told.append, page_id="two")
    moved = Call("alpha", origin=holder, holder=holder, running=True)
    call_windows.pages.extend([holder, other])
    call_windows.calls.append(moved)
    try:
        call_windows.call_changed_bot("one", "beta")
        assert [f["bot_id"] for f in told] == ["beta"]
        call_windows.call_changed_bot("", "gamma")
        assert moved.bot_id == "beta"
    finally:
        call_windows.pages.clear()
        call_windows.calls.clear()
