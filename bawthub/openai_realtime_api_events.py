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
    # TASK-2788: reply speech speed (1.0 = normal) for voices that support it.
    speech_rate: float | None = Field(default=None, ge=0.5, le=2.0)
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
    # TASK-3867: False for text typed without attachments, so it leaves the
    # caller's box alone.
    attachments: bool = True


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


class BawtHubInterrupt(BaseEvent[Literal["bawthub.interrupt"]]):
    """TASK-2785: the caller pressed Stop talking; cut the bot's reply off."""


class InputAudioBufferSpeechStarted(
    BaseEvent[Literal["input_audio_buffer.speech_started"]]
):
    """Speech started according to the STT.

    Note this is not symmetrical with `InputAudioBufferSpeechStopped` because it's based
    on the STT and not the VAD signal. This is because sometimes the VAD will think
    there is speech but then nothing will end up getting transcribed. If we were using
    the VAD for both events we might get a start event without a stop event.
    For VAD interruptions, see `BawtHubInterruptedByVAD`.
    """


class InputAudioBufferSpeechStopped(
    BaseEvent[Literal["input_audio_buffer.speech_stopped"]]
):
    """A pause was detected by the VAD."""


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


class ResponseTextDone(BaseEvent[Literal["response.text.done"]]):
    text: str


class ResponseAudioDelta(BaseEvent[Literal["response.audio.delta"]]):
    delta: str  # Base64-encoded Opus, or int16 PCM on a `?format=pcm16` call


class ResponseAudioDone(BaseEvent[Literal["response.audio.done"]]):
    pass


class TranscriptLogprob(BaseModel):
    bytes: bytes
    logprob: float
    token: str


class ConversationItemInputAudioTranscriptionDelta(
    BaseEvent[Literal["conversation.item.input_audio_transcription.delta"]]
):
    delta: str
    start_time: float  # BawtHub extension


class BawtHubResponseTextDeltaReady(
    BaseEvent[Literal["bawthub.response.text.delta.ready"]]
):
    delta: str


class BawtHubInterruptedByVAD(BaseEvent[Literal["bawthub.interrupted_by_vad"]]):
    """The VAD interrupted the response generation."""


class BawtHubVoiceNotice(BaseEvent[Literal["bawthub.voice_notice"]]):
    """Local service status, shown on screen; never an assistant answer."""

    text: str
    # True only when llm-bawt definitely refused the turn before admission
    # (HTTP 429/503 on the request itself), so the client may offer the
    # typed text back. Queued, accepted or uncertain outcomes stay False.
    refused: bool = False


class ServiceAnimation(BaseEvent[Literal["service.animation"]]):
    """Animation chosen by the LLM for the current response."""

    animation: str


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
    """Explicit server-side conversation phase for the voice UI (TASK-299)."""

    state: ConversationPhase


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


class BawtHubCallResumed(BaseEvent[Literal["bawthub.call_resumed"]]):
    """TASK-4199: the answer to ``SessionConfig.resumed``.

    One event, so the page never learns half of it if this connection drops too.
    """

    # The newest reply so far, which the page may have missed. It counts as seen
    # from here on: only replies after it can hold the caller's next words.
    last_response: str | None = None
    # The words the page gave as unsent had already gone out.
    words_sent: bool = False


# Server events (from OpenAI to client)
ServerEvent = Union[
    Error,
    SessionUpdated,
    ResponseTextDelta,
    ResponseTextDone,
    ResponseAudioDelta,
    ResponseAudioDone,
    ResponseCreated,
    ConversationItemInputAudioTranscriptionDelta,
    InputAudioBufferSpeechStarted,
    InputAudioBufferSpeechStopped,
    BawtHubResponseTextDeltaReady,
    BawtHubInterruptedByVAD,
    ServiceAnimation,
    BawtHubConversationState,
    BawtHubPendingSubmit,
    BawtHubCallResumed,
    BawtHubUtteranceDiscarded,
    BawtHubUtteranceDropped,
    BawtHubTranscriptionPartial,
    BawtHubVoiceNotice,
    BawtHubAttachmentsClaimed,
    BawtHubAttachmentsSent,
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
]
