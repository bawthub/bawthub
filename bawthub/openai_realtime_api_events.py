"""See OpenAI's docs: https://platform.openai.com/docs/api-reference/realtime

https://platform.openai.com/docs/api-reference/realtime-client-events
https://platform.openai.com/docs/api-reference/realtime-server-events
"""

import random
from typing import (
    Any,
    Generic,
    Literal,
    TypeVar,
    Union,
    get_args,
    get_origin,
)

from pydantic import BaseModel, Field, model_validator

T = TypeVar("T", bound=str)

# Who speaks on a call (TASK-4751): the bot reading out its reply, the bot saying a
# short version of a reply it writes in full, or OpenAI's live voice doing that.
Speaker = Literal["bot", "narrator", "openai"]


def random_id(prefix: str) -> str:
    """e.g. event_BJhGUIswO2u7vA2Cxw3Jy"""
    n_characters = 21
    alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    return prefix + "_" + "".join(random.choices(alphabet, k=n_characters))


class BaseEvent(BaseModel, Generic[T]):
    type: T = None  # type: ignore - will be set by validator below
    event_id: str = Field(default_factory=lambda: random_id("event"))

    @model_validator(mode="after")
    def set_type_from_generic(self) -> "BaseEvent":
        if type(self) == BaseEvent:  # noqa - we want to use type() == and not isinstance
            raise ValueError("Cannot instantiate BaseEvent directly")

        # e.g. Literal["session.update"]
        type_argument = self.__class__.model_fields["type"].annotation

        if get_origin(type_argument) is not Literal:
            # I don't know how to enforce this in the type system directly
            raise ValueError("Type argument is not a Literal")

        self.type = get_args(type_argument)[0]  # e.g. "session.update"

        return self


class ErrorDetails(BaseModel):
    type: str
    code: str | None = None
    message: str
    param: str | None = None
    # ours, not part of the OpenAI API:
    details: object | None = None


class Error(BaseEvent[Literal["error"]]):
    error: ErrorDetails


class AnimationDescriptor(BaseModel):
    """One avatar animation the LLM may pick from (TASK-214).

    Sent by the client (bawthub frontend) so the LLM service stays stateless
    w.r.t. the animation catalog. The frontend owns this list in Prisma.
    """

    name: str
    description: str | None = None


class ResumedCall(BaseModel):
    """TASK-4199: this session goes on with a call whose connection dropped."""

    # The words on the caller's screen that had not been sent yet.
    unsent_text: str = ""
    # The newest ``response.created`` event the page received, if any.
    last_response: str | None = None
    # TASK-4301: how many words of that reply reached the caller's speakers.
    heard_words: int | None = Field(default=None, ge=0)
    # TASK-4805: the page the call ran on until now, when it moves to this one.
    from_page: str = Field(default="", max_length=64)


class SessionConfig(BaseModel):
    voice: str | None = None
    voice_name: str | None = None
    user_id: str | None = None
    bot_id: str | None = None
    session_id: str | None = None
    paused: bool | None = None
    # TASK-2785: seconds a finished utterance waits on screen before it is
    # sent, so the caller can cancel or edit a bad transcription. 0 = off.
    review_seconds: float | None = Field(default=None, ge=0, le=15)
    # TASK-4094: only this phrase (or Send now) sends; a pause just holds the
    # words. "" = off, None = unchanged.
    send_keyword: str | None = Field(default=None, max_length=60)
    # TASK-4523: the bot's own reply speed (1.0 = normal) for voices that
    # support it. An explicit null follows the voice's own speed. (Older apps
    # send a per-device `speech_rate`, always 1; it is ignored.)
    bot_speed: float | None = Field(default=None, ge=0.5, le=2.0)
    # TASK-2863: seconds of caller silence before the bot checks in. 0 = off.
    quiet_check_seconds: float | None = Field(default=None, ge=0, le=600)
    # TASK-2957: keep only the caller's own voice. None = unchanged.
    voice_filter: bool | None = None
    tts_mode: bool | None = None
    include_summaries: bool | None = None
    # TASK-214: avatar animation catalog (filtered to enabled) and visibility
    # signal both flow through the session so each LLM turn can use them.
    animations: list[AnimationDescriptor] | None = None
    avatar_visible: bool | None = None
    resumed: ResumedCall | None = None
    # TASK-4732: who speaks on this call, whatever the bot's setting; None =
    # unchanged. During a call the change waits for a quiet moment, and
    # `bawthub.speaker` answers (TASK-4742). It lasts until the call moves to
    # another bot. A caller that reconnects sends it again.
    speaker: Speaker | None = None


class SessionUpdate(BaseEvent[Literal["session.update"]]):
    session: SessionConfig


class SessionUpdated(BaseEvent[Literal["session.updated"]]):
    session: SessionConfig
    # TASK-4003: tells the iPhone app that this server knows `?format=pcm16`.
    audio_format: Literal["opus", "pcm16"] = "opus"


class InputAudioBufferAppend(BaseEvent[Literal["input_audio_buffer.append"]]):
    audio: str  # Base64-encoded Opus, or int16 PCM on a `?format=pcm16` call


class BawtHubTextPrompt(BaseEvent[Literal["bawthub.text_prompt"]]):
    text: str
    # TASK-3867: True takes what is in the caller's box, False leaves it alone.
    # TASK-4902: a list is the stored assets this text goes with, and only those.
    attachments: bool | list[str] = True
    # The page's name for it, answered by ``bawthub.prompt_settled``.
    prompt_id: str = ""


class BawtHubAttachment(BaseEvent[Literal["bawthub.attachment"]]):
    """TASK-3867: one attachment in the caller's message box.

    ``ready`` carries the stored asset's id, or for a private bot the inline
    content part (never stored). ``failed`` stays in the box and is not sent.
    """

    key: str
    status: Literal["uploading", "ready", "failed", "removed"]
    attachment_id: str | None = None
    part: dict[str, Any] | None = None


class BawtHubForceResponse(BaseEvent[Literal["bawthub.force_response"]]):
    """Client-initiated end-of-turn signal.

    Tells the server to stop waiting for VAD pause-detection on the user's
    audio and trigger LLM generation immediately. Effectively the same code
    path as a VAD-detected pause, just driven by an explicit user action
    (a "send" / "I'm done" button on the voice UI).

    Behavior depends on conversation state:
      - ``user_speaking``: flush STT and generate response.
      - ``bot_speaking`` / ``waiting_for_user``: no-op (logged on the
        server). The existing VAD-interrupt + text-prompt paths already
        cover those cases.
    """


class BawtHubCancelPending(BaseEvent[Literal["bawthub.cancel_pending"]]):
    """TASK-2785: discard the utterance waiting in review; nothing is sent."""


class BawtHubStartOver(BaseEvent[Literal["bawthub.start_over"]]):
    """TASK-3883: drop everything heard so far, mid-speech; keep listening."""


class BawtHubCallSwitchReady(BaseEvent[Literal["bawthub.call_switch_ready"]]):
    """TASK-4241: the page's answer to ``call_switch_prepare``."""

    switch_id: str
    # The new bot's voice on this page; None speaks with the default voice.
    voice: str | None = None
    # The new bot's own speed; None follows its voice's speed.
    bot_speed: float | None = Field(default=None, ge=0.5, le=2.0)
    # The private conversation open with that bot, if any.
    session_id: str | None = None


class BawtHubCallSwitchRequest(BaseEvent[Literal["bawthub.call_switch_request"]]):
    """TASK-4740: the caller picked another bot by hand. Answered like any move,
    or with ``call_switch_refused``."""

    bot_id: str = Field(min_length=1)


class BawtHubInterrupt(BaseEvent[Literal["bawthub.interrupt"]]):
    """TASK-2785: the caller pressed Stop talking; cut the bot's reply off."""


class Response(BaseModel):
    object: Literal["realtime.response"] = "realtime.response"
    # We currently only use in_progress
    status: Literal["in_progress", "completed", "cancelled", "failed", "incomplete"]
    voice: str


class ResponseCreated(BaseEvent[Literal["response.created"]]):
    response: Response


class ResponseTextDelta(BaseEvent[Literal["response.text.delta"]]):
    delta: str
    # BawtHub extension (TASK-3870): when a spoken word starts, in seconds of
    # the call's audio stream. The handler sets it relative to the audio it has
    # queued so far; emit_loop makes it count from the start of the call.
    at: float | None = None
    # TASK-4301: when it ends, counted the same way.
    end: float | None = None
    # The text has its own spaces and may be part of a word; otherwise it is a word.
    spaced: bool = False
    # The id this line is saved in the chat under when it is a short version
    # (TASK-4692, TASK-4751); "" when it reads a reply the chat already has.
    line_id: str = ""
    # The chat message whose reply that line tells, when it tells one (TASK-4742).
    tells: str = ""
    # When that line is heard, as the chat will have it (TASK-4865).
    began: float | None = None


class ResponseAudioDelta(BaseEvent[Literal["response.audio.delta"]]):
    delta: str  # Base64-encoded Opus, or int16 PCM on a `?format=pcm16` call


class ResponseAudioDone(BaseEvent[Literal["response.audio.done"]]):
    pass


class ConversationItemInputAudioTranscriptionDelta(
    BaseEvent[Literal["conversation.item.input_audio_transcription.delta"]]
):
    delta: str
    start_time: float  # BawtHub extension
    # The caller's line these words belong to, on a call a live voice answers.
    item_id: str = ""
    spaced: bool = False  # as in ResponseTextDelta


class ConversationItemInputAudioTranscriptionCompleted(
    BaseEvent[Literal["conversation.item.input_audio_transcription.completed"]]
):
    """A live voice is done with these lines of the caller's: saved, or sent to the bot."""

    item_ids: list[str]
    # Set when saving failed: the words, for the page to keep instead.
    unsaved_text: str = ""


class BawtHubInterruptedByVAD(BaseEvent[Literal["bawthub.interrupted_by_vad"]]):
    """The VAD interrupted the response generation."""


class BawtHubVoiceNotice(BaseEvent[Literal["bawthub.voice_notice"]]):
    """Local service status, shown on screen; never an assistant answer."""

    text: str
    # True only when the caller's words definitely never got in (no connection,
    # or HTTP 429/503 on the request itself), so the client puts them back in
    # the message box. Queued, accepted or uncertain outcomes stay False.
    refused: bool = False
    # With ``refused``: those words, without any typed ones the page was already
    # told of by ``bawthub.prompt_settled``.
    unsent_text: str = ""
    # TASK-4301: no answer is coming, so the page plays a tone as well.
    failed: bool = False


class BawtHubSpeaker(BaseEvent[Literal["bawthub.speaker"]]):
    """TASK-4742: who speaks on this call.

    Sent when that changes, and to answer a caller who asked for one. It then
    counts from the next line on. ``error``: why what they asked for can't be.
    """

    speaker: Speaker
    error: str = ""


# Explicit voice conversation phase (TASK-299).
#
# The voice backend previously had no explicit conversation state — it was
# inferred from the last chat message (chatbot.conversation_state()). This is
# the observable state machine emitted to the client:
#
#   listening      → collecting the user's speech (or idle, waiting for them)
#   captured       → a pause was detected; STT is flushing before the LLM call
#   review         → the finished utterance waits on screen before it is sent
#                    (TASK-2785); cancel, send now or more speech ends it
#   waiting_llm    → LLM request in flight, FIRST TOKEN still pending
#   streaming_text → LLM tokens are streaming; TTS FIRST AUDIO still pending
#   speaking_tts   → TTS audio is playing back to the user
#
# The waiting_llm / streaming_text split is deliberate: it lets the UI tell
# apart "waiting on the model" from "model is composing, waiting on TTS audio"
# — two different delays the old single "thinking" state couldn't distinguish.
ConversationPhase = Literal[
    "listening",
    "captured",
    "review",
    "waiting_llm",
    "streaming_text",
    "speaking_tts",
]


class BawtHubConversationState(BaseEvent[Literal["bawthub.conversation_state"]]):
    """Explicit server-side conversation phase for the voice UI (TASK-299).

    ``user_message_id``: with ``waiting_llm``, the message the caller's words
    become in the chat, so the page knows it when it lands (TASK-5047). Empty
    when no message goes out, or when a live voice saves their lines itself.
    """

    state: ConversationPhase
    user_message_id: str = ""


class BawtHubPendingSubmit(BaseEvent[Literal["bawthub.pending_submit"]]):
    """TASK-2785: the utterance now in review and how long until it is sent.

    Sent as the phase becomes ``review``; leaving that phase ends the review.
    With ``keyword`` there is no countdown: it waits for that phrase or Send now
    (TASK-4094).
    """

    text: str
    seconds: float
    keyword: str | None = None


class BawtHubAttachmentsClaimed(BaseEvent[Literal["bawthub.attachments_claimed"]]):
    """TASK-3867: a spoken message is going out with these, so a typed one must
    leave them. Empty: it didn't go, and they are free again."""

    keys: list[str]


class BawtHubAttachmentsSent(BaseEvent[Literal["bawthub.attachments_sent"]]):
    """TASK-3867: llm-bawt has the caller's message, with these attachments.

    ``unsent`` were in the box but not ready; they stay there. ``rejected``
    went out with a message llm-bawt turned down; they stay too, but only go
    again if the caller attaches them again or types a message.
    """

    keys: list[str]
    unsent: list[str]
    rejected: list[str] = []
    user_message_id: str
    text: str


PromptOutcome = Literal["admitted", "refused", "unsure"]


class BawtHubPromptSettled(BaseEvent[Literal["bawthub.prompt_settled"]]):
    """TASK-4902: what became of one ``bawthub.text_prompt``.

    ``admitted``: llm-bawt has it. ``refused``: it never got in. ``unsure``: it
    went out and nothing said which. The page keeps ``text`` for the last two.
    """

    prompt_id: str
    outcome: PromptOutcome
    text: str


class BawtHubTranscriptionPartial(BaseEvent[Literal["bawthub.transcription_partial"]]):
    """TASK-3527: the live guess after the heard words; "" clears it."""

    text: str


class BawtHubUtteranceDropped(BaseEvent[Literal["bawthub.utterance_dropped"]]):
    """TASK-3031: the cleanup step judged the utterance noise and didn't send it.

    Followed by ``utterance_discarded``. The client shows the dropped text
    briefly with Send anyway, which sends it as a text prompt.
    """

    text: str


class BawtHubUtteranceDiscarded(BaseEvent[Literal["bawthub.utterance_discarded"]]):
    """TASK-2785: the caller's current utterance was dropped, not sent.

    Cancelled in review, or STT noise with no words. The client removes the
    caller's live line; the next word starts a fresh one.
    """


class BawtHubWordsWaiting(BaseEvent[Literal["bawthub.words_waiting"]]):
    """TASK-4239: the caller's words answered no question form, so they
    still have to go out as a message.

    The page holds them as unsent, until the next ``response.created``.
    """

    text: str


class BawtHubCallResumed(BaseEvent[Literal["bawthub.call_resumed"]]):
    """TASK-4199: the answer to ``SessionConfig.resumed``.

    One event, so the page never learns half of it if this connection drops too.
    """

    # The newest reply so far, which the page may have missed. It counts as seen
    # from here on: only replies after it can hold the caller's next words.
    last_response: str | None = None
    # The words the page gave as unsent had already gone out.
    words_sent: bool = False


class BawtHubCallSwitchPrepare(BaseEvent[Literal["bawthub.call_switch_prepare"]]):
    """TASK-4241: the call is about to move to ``bot_id``. The page answers with
    ``call_switch_ready``; nothing changes on screen yet."""

    switch_id: str
    bot_id: str


class BawtHubCallSwitched(BaseEvent[Literal["bawthub.call_switched"]]):
    """TASK-4241: the call is ``bot_id``'s from here on."""

    switch_id: str
    bot_id: str


class BawtHubCallSwitchRefused(BaseEvent[Literal["bawthub.call_switch_refused"]]):
    """TASK-4740: the bot the caller picked can't take the call; it stays as it was."""

    bot_id: str
    reason: str


# Server events (from OpenAI to client)
ServerEvent = Union[
    Error,
    SessionUpdated,
    ResponseTextDelta,
    ResponseAudioDelta,
    ResponseAudioDone,
    ResponseCreated,
    ConversationItemInputAudioTranscriptionDelta,
    ConversationItemInputAudioTranscriptionCompleted,
    BawtHubInterruptedByVAD,
    BawtHubConversationState,
    BawtHubPendingSubmit,
    BawtHubCallResumed,
    BawtHubUtteranceDiscarded,
    BawtHubWordsWaiting,
    BawtHubUtteranceDropped,
    BawtHubTranscriptionPartial,
    BawtHubVoiceNotice,
    BawtHubAttachmentsClaimed,
    BawtHubAttachmentsSent,
    BawtHubPromptSettled,
    BawtHubCallSwitchPrepare,
    BawtHubCallSwitched,
    BawtHubCallSwitchRefused,
    BawtHubSpeaker,
]

# Client events (from client to OpenAI)
ClientEvent = Union[
    SessionUpdate,
    InputAudioBufferAppend,
    BawtHubTextPrompt,
    BawtHubAttachment,
    BawtHubForceResponse,
    BawtHubCancelPending,
    BawtHubStartOver,
    BawtHubInterrupt,
    BawtHubCallSwitchReady,
    BawtHubCallSwitchRequest,
]
