import asyncio
import json
import logging
import re
import uuid
from typing import Any, AsyncIterator, Awaitable, Callable, Protocol

import httpx

from bawthub.call_attachments import Taken, with_attachments
from bawthub.call_lines import WrittenSoFar
from bawthub.constants import LLM_MODEL
from bawthub.llm_client import LLMEndpoint, client, sent_trace
from bawthub.tts.call_turns import mark_call_turn
from bawthub.tts.question_speech import QUESTION_TOOL, spoken_question

logger = logging.getLogger(__name__)

INTERRUPTION_CHAR = "—"  # em-dash
USER_SILENCE_MARKER = "..."
# llm-bawt's negotiated extension frame (X-LLM-Bawt-Extension-Events: comment):
# an SSE comment carrying the JSON a legacy data frame would.
EXTENSION_EVENT = ": llm-bawt-event "
ADMISSION_EVENT = ": llm-bawt-admission "
# TASK-3498: wait before re-attaching a dropped question watch.
QUESTION_RESUBSCRIBE_S = 5.0

# Markdown link: [text](url) → keep just "text"
_MD_LINK_RE = re.compile(r"\[([^\]]*)\]\([^)]+\)")
# Bare URLs (https://..., http://..., www....)
_BARE_URL_RE = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)


def _strip_urls(text: str) -> str:
    """Remove URLs from text destined for TTS.

    Markdown links like [Link text](https://example.com) become "Link text".
    Bare URLs are removed entirely.
    """
    text = _MD_LINK_RE.sub(r"\1", text)
    text = _BARE_URL_RE.sub("", text)
    return text


# Cap on how much text we hold back waiting for an unterminated token or an
# unclosed markdown link before giving up and releasing it.
_MAX_HOLDBACK_CHARS = 2000
_SPACE_RE = re.compile(r"\s+")


def _strip_safe_cut(buffer: str) -> int:
    """Index up to which `buffer` can be URL-stripped safely.

    URLs and markdown links may arrive split across deltas, so only text up
    to the last whitespace is complete; an unclosed ``[...](...`` link before
    that point is held back too (link text may contain spaces).
    """
    if len(buffer) > _MAX_HOLDBACK_CHARS:
        return len(buffer)
    cut = 0
    for match in _SPACE_RE.finditer(buffer):
        cut = match.end()
    open_i = buffer.rfind("[", 0, cut)
    if open_i != -1:
        link = _MD_LINK_RE.match(buffer, open_i)
        tail = buffer[open_i:]
        close_i = tail.find("]")
        maybe_link = close_i == -1 or (
            tail[close_i + 1 : close_i + 2] in ("", "(") and link is None
        )
        if maybe_link or (link is not None and link.end() > cut):
            cut = open_i
    return cut


# TASK-3700: fenced code blocks are for the screen, never read aloud. Inline
# code is read as plain text without its backticks.
_FENCE = "```"
_INLINE_HOLD_CHARS = 300


def _cut_code(buf: str, in_fence: bool, final: bool) -> tuple[str, str, bool]:
    """Split ``buf`` into (speakable text, held remainder, still-in-fence).

    Fenced blocks are dropped whole, an unclosed one to the end. Inline spans
    keep their words. Text that may still become a fence or a span (a trailing
    backtick, an unclosed span) is held back.
    """
    out: list[str] = []
    i = 0
    while True:
        if in_fence:
            j = buf.find(_FENCE, i)
            if j == -1:
                # Keep a possible split closing marker; drop the rest.
                rest = "" if final else buf[max(i, len(buf) - 2) :]
                return "".join(out), rest, True
            i = j + len(_FENCE)
            in_fence = False
            out.append(" ")
            continue
        k = buf.find("`", i)
        if k == -1:
            out.append(buf[i:])
            return "".join(out), "", False
        out.append(buf[i:k])
        if buf.startswith(_FENCE, k):
            i = k + len(_FENCE)
            in_fence = True
            continue
        if not final and not buf[k:].strip("`"):
            return "".join(out), buf[k:], False  # maybe the start of a fence
        if buf.startswith("``", k):
            i = k + 2
            continue
        end = buf.find("`", k + 1)
        if end == -1:
            if final or len(buf) - k > _INLINE_HOLD_CHARS:
                out.append(buf[k + 1 :])
                return "".join(out), "", False
            return "".join(out), buf[k:], False
        out.append(buf[k + 1 : end])
        i = end + 1


async def drop_code_for_speech(iterator: AsyncIterator[str]) -> AsyncIterator[str]:
    """Stream ``iterator`` without fenced code blocks or inline backticks."""
    buf = ""
    in_fence = False
    async for delta in iterator:
        text, buf, in_fence = _cut_code(buf + delta, in_fence, final=False)
        if text:
            yield text
    text, _, _ = _cut_code(buf, in_fence, final=True)
    if text:
        yield text


# TASK-3833: a list item or heading is read without its marker and ends as its
# own sentence; the TTS never sees line breaks, so items would run together.
_LIST_MARK_RE = re.compile(r"[ \t]*(?:[-*+]|#{1,6}|\d{1,3}[.)])[ \t]+(?=\S)")
_MAYBE_LIST_MARK_RE = re.compile(r"[ \t]*(?:[-*+]|#{1,6}|\d{1,3}[.)]?)?[ \t]*")
_ITEM_ENDED_RE = re.compile(r"[.!?:;,\u2026][\"')\]*_~\u201d\u2019]*$")


async def speak_list_items(iterator: AsyncIterator[str]) -> AsyncIterator[str]:
    """Stream ``iterator`` with each markdown list item and heading as a
    spoken sentence."""
    buf = ""
    line_start = True
    in_item = False
    tail = ""  # the end of the current item, to see if it is punctuated
    async for delta in iterator:
        buf += delta
        out: list[str] = []
        while buf:
            if line_start:
                if _MAYBE_LIST_MARK_RE.fullmatch(buf):
                    break  # may still become a list marker
                mark = _LIST_MARK_RE.match(buf)
                in_item = mark is not None
                buf = buf[mark.end() :] if mark else buf
                line_start = False
                tail = ""
            line, newline, rest = buf.partition("\n")
            if in_item:
                text = line.rstrip()
                out.append(text)
                tail = (tail + text)[-16:]
                if not newline:
                    buf = line[len(text) :]  # spaces that may end the item
                    break
                if not _ITEM_ENDED_RE.search(tail):
                    out.append(".")
            else:
                out.append(line)
            out.append(newline)
            buf = rest
            line_start = bool(newline)
        if text := "".join(out):
            yield text
    if buf:
        yield buf


_SENTENCE_END_RE = re.compile(r"[.!?:;。！？؟।][\"'”’」』)\]]*$")
# The speech session's own wait for more text follows this one, and both must
# pass before the words already playing run out (about 1.4 s, TASK-4083).
RECHUNK_IDLE_FLUSH_S = 0.3


def ends_sentence(text: str) -> bool:
    return _SENTENCE_END_RE.search(text.rstrip()) is not None


async def stop_read(read: asyncio.Future[Any]) -> None:
    """End a stream read nobody will use and collect its result. Left running, it
    fails when the connection closes and asyncio logs an unretrieved exception."""
    read.cancel()
    await asyncio.wait({read})
    if not read.cancelled():
        read.exception()


async def idle_marked(
    iterator: AsyncIterator[str], idle_s: float | None, *, again: bool = False
) -> AsyncIterator[str | None]:
    """Yield the iterator's items, plus ``None`` once each time it stalls ``idle_s``.

    ``again``: once more after every further ``idle_s`` of the same stall.
    """
    if not idle_s:
        async for item in iterator:
            yield item
        return
    it = aiter(iterator)
    pending: asyncio.Future | None = None
    try:
        while True:
            if pending is None:
                pending = asyncio.ensure_future(anext(it))
            done, _ = await asyncio.wait({pending}, timeout=idle_s)
            if not done:
                yield None
                if again:
                    continue
                await asyncio.wait({pending})
            try:
                item = pending.result()
            except StopAsyncIteration:
                pending = None
                return
            pending = None
            yield item
    finally:
        if pending is not None:
            await stop_read(pending)


async def rechunk_to_words(
    iterator: AsyncIterator[str], idle_flush_s: float | None = RECHUNK_IDLE_FLUSH_S
) -> AsyncIterator[str]:
    """Rechunk the stream of text to whole words.

    Otherwise the TTS doesn't know where word boundaries are and will mispronounce
    split words.

    The spaces will be included with the next word, so "foo bar baz" will be split into
    "foo", " bar", " baz".
    Multiple space-like characters will be merged to a single space.

    Markdown links and bare URLs are stripped, but only once they are complete
    (a URL split across deltas must not be half-stripped and half-spoken).

    TASK-3528: the last word is normally held until the next delta proves it
    complete. When the stream goes quiet after a finished sentence (an agent
    bot pausing for tool calls), that sentence's last word is released after
    ``idle_flush_s`` so speech doesn't stop one word short for minutes.

    TASK-3700: fenced code blocks are dropped first; inline code loses its
    backticks and is read as text.

    TASK-3833: list items lose their marker and end as their own sentence.
    """
    buffer = ""
    prefix = ""
    async for delta in idle_marked(
        speak_list_items(drop_code_for_speech(iterator)), idle_flush_s
    ):
        if delta is None:
            word = buffer.strip()
            if (
                word
                and ends_sentence(word)
                and _strip_safe_cut(buffer + " ") == len(buffer) + 1
            ):
                word = _strip_urls(word)
                if word:
                    yield prefix + word
                    prefix = " "
                buffer = ""
            continue
        buffer = buffer + delta
        cut = _strip_safe_cut(buffer)
        if cut == 0:
            continue
        ready = _strip_urls(buffer[:cut])
        rest = buffer[cut:]
        last = 0
        for match in _SPACE_RE.finditer(ready):
            chunk = ready[last : match.start()]
            last = match.end()
            if chunk != "":
                yield prefix + chunk
            prefix = " "
        buffer = ready[last:] + rest

    buffer = _strip_urls(buffer)
    last = 0
    for match in _SPACE_RE.finditer(buffer):
        chunk = buffer[last : match.start()]
        last = match.end()
        if chunk != "":
            yield prefix + chunk
        prefix = " "
    if buffer[last:] != "":
        yield prefix + buffer[last:]


async def speech_text(text: str) -> str:
    """A finished message as it is read aloud, by the same rules as a live reply."""

    async def whole() -> AsyncIterator[str]:
        yield text

    words = [word async for word in rechunk_to_words(whole(), idle_flush_s=None)]
    return "".join(words).strip()


class LLMStream(Protocol):
    async def chat_completion(
        self, messages: list[dict[str, str]]
    ) -> AsyncIterator[str]:
        """Get a chat completion from the LLM."""
        ...


class StatelessLLMStream:
    """LLM stream for servers that handle their own context/history."""

    def __init__(
        self,
        endpoint: LLMEndpoint | None = None,
        temperature: float = 1.0,
        bot: str | None = None,
        user_id: str | None = None,
        tts_mode: bool = False,
        narrated: bool = False,
        own_narrator: bool = False,
        narrator_pronoun: str = "they",
        include_summaries: bool = True,
        animations: list[dict[str, Any]] | None = None,
        avatar_visible: bool = False,
        on_notice: Callable[[str], Awaitable[None]] | None = None,
        session_id: str | None = None,
        user_message_id: str | None = None,
    ):
        self.endpoint = endpoint or LLMEndpoint()
        self.model = LLM_MODEL or "default"
        self.temperature = temperature
        self.bot = bot
        self.user_id = user_id
        self.tts_mode = tts_mode
        #: TASK-4696: Narrator tells the caller the reply, so the bot writes it in
        #: full. ``on_step`` gets what it does now ("" for nothing) and its steps so far.
        self.narrated = narrated
        self.on_step: Callable[[str, list[str]], None] | None = None
        #: TASK-4751: llm-bawt sends short lines to say in the bot's own voice beside
        #: the full reply, and only those are given here. ``on_narration`` hears True
        #: before the first of them, and False when the reply's own words come
        #: instead: there are no lines, or they stopped.
        self.own_narrator = own_narrator
        self.narrator_pronoun = narrator_pronoun
        self.narrating: bool | None = None  # None until that is known
        self.on_narration: Callable[[bool], Awaitable[None]] | None = None
        self.include_summaries = include_summaries
        # TASK-214: animations come from bawthub Prisma (via the session), not
        # llm-bawt. Each request includes the catalog the model may pick from.
        self.animations = animations or []
        self.avatar_visible = avatar_visible
        self.on_notice = on_notice
        #: TASK-3865: an empty stream is accounted for: the reply was cancelled,
        #: stopped or merged into another turn, or the caller saw a notice.
        self.settled = False
        #: TASK-4344: a newer request ended this one before it was finished.
        self.replaced = False
        #: TASK-4301: the last notice means no answer will be spoken.
        self.failed = False
        self.session_id = session_id
        #: TASK-3268: the question form this call last read aloud, and the
        #: continuation linkage when a turn carries a spoken answer back.
        self.spoken_question_id: str | None = None
        self.parent_turn_id: str | None = None
        self.answered_question_id: str | None = None
        #: TASK-3867: attachments this message carries.
        self.attachments: Taken | None = None
        #: TASK-4241: with the first message to a bot this call was moved to. It
        #: says who passed the call on.
        self.call_handover_ticket: str | None = None
        #: TASK-4754: what the call itself said when that bot came on.
        self.call_pickup_said: str | None = None
        #: Whether the whole request went out. Until then it can't be in chat,
        #: however the attempt ended (refused connect, timeout, cancellation).
        self.request_sent = False
        self.written = WrittenSoFar()
        #: Called at that moment.
        self.on_sent: Callable[[], None] | None = None
        #: Called once llm-bawt has shown it accepted the message: a receipt or
        #: part of a reply. A 200 alone can still be followed by a refusal.
        self.on_accepted: Callable[[], None] | None = None
        # A stream instance belongs to one voice turn. Make its canonical IDs
        # available before the HTTP request.
        self.user_message_id = user_message_id or str(uuid.uuid4())
        self.assistant_message_id = str(uuid.uuid4())

    async def _tell(self, text: str, *, failed: bool = False) -> None:
        """Show a status on screen. A call never speaks words the bot didn't write."""
        self.settled = True
        self.failed = failed
        if self.on_notice:
            await self.on_notice(text)

    async def _set_narrating(self, on: bool) -> None:
        self.narrating = on
        if self.on_narration:
            await self.on_narration(on)

    @staticmethod
    async def _open_questions(
        http: httpx.AsyncClient, url: str, params: dict, headers: dict
    ) -> list[dict] | None:
        """The bot's open question forms, or None if they can't be read."""
        try:
            response = await http.get(url, params=params, headers=headers)
            response.raise_for_status()
            rows = response.json().get("data")
        except (httpx.HTTPError, ValueError, AttributeError):
            return None
        return (
            [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else None
        )

    async def _open_question_ids(
        self, http: httpx.AsyncClient, url: str, params: dict, headers: dict
    ) -> set[str] | None:
        rows = await self._open_questions(http, url, params, headers)
        if rows is None:
            return None
        return {i for r in rows if isinstance(i := r.get("tool_use_id"), str)}

    async def _new_open_question(
        self,
        http: httpx.AsyncClient,
        url: str,
        params: dict,
        headers: dict,
        earlier: set[str],
    ) -> tuple[str, str] | None:
        """(id, spoken text) of a question form this turn opened, if any."""
        for row in await self._open_questions(http, url, params, headers) or []:
            call_id = row.get("tool_use_id")
            if (
                not isinstance(call_id, str)
                or call_id in earlier
                or row.get("tool_name") != QUESTION_TOOL
            ):
                continue
            spoken = spoken_question(row.get("arguments"))
            if spoken:
                return call_id, spoken
        return None

    @staticmethod
    def _asked_in_event(event: Any, earlier: set[str]) -> tuple[str, str] | None:
        """(id, spoken text) if this live event opened a new question form."""
        if (
            not isinstance(event, dict)
            or event.get("replayed")
            or event.get("_type") != "tool_await_result"
            or event.get("tool_name") != QUESTION_TOOL
        ):
            return None
        call_id = event.get("tool_use_id")
        if not isinstance(call_id, str) or not call_id or call_id in earlier:
            return None
        spoken = spoken_question(event.get("arguments"))
        return (call_id, spoken) if spoken else None

    async def _question_from_events(
        self,
        http: httpx.AsyncClient,
        base_url: str,
        params: dict,
        headers: dict,
        earlier: set[str],
    ) -> tuple[str, str] | None:
        """One subscription to llm-bawt's event stream for the bot and user.
        Once it is attached, one read catches a form opened before it."""
        ws_params = {**params, "consumer_id": f"call-question-{uuid.uuid4().hex}"}
        async with http.stream(
            "GET", f"{base_url}/ws", params=ws_params, headers=headers
        ) as resp:
            resp.raise_for_status()
            name: str | None = None
            data: list[str] = []
            async for line in resp.aiter_lines():
                if line.startswith("event:"):
                    name = line[len("event:") :].strip()
                elif line.startswith("data:"):
                    data.append(line[len("data:") :].lstrip())
                elif line == "":
                    asked = None
                    if name == "hello":
                        asked = await self._new_open_question(
                            http,
                            f"{base_url}/chat/pending-questions",
                            params,
                            headers,
                            earlier,
                        )
                    elif name == "event" and data:
                        asked = self._asked_in_event(
                            json.loads("\n".join(data)), earlier
                        )
                    if asked:
                        return asked
                    name, data = None, []
        return None

    async def _watch_questions(
        self, base_url: str, params: dict, headers: dict, earlier: set[str]
    ) -> tuple[str, str]:
        """TASK-3498: wait for a question form the queued turn opens, from
        llm-bawt's live ``tool_await_result`` events instead of polling the
        open forms every second. Runs until it finds one or is cancelled."""
        async with client(httpx.Timeout(10, read=None)) as http:
            while True:
                try:
                    asked = await self._question_from_events(
                        http, base_url, params, headers, earlier
                    )
                    if asked:
                        return asked
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    logger.warning(
                        "Call question watch dropped (%s); re-attaching",
                        type(exc).__name__,
                    )
                await asyncio.sleep(QUESTION_RESUBSCRIBE_S)

    async def _start_question_watch(
        self,
        http: httpx.AsyncClient,
        base_url: str,
        params: dict,
        headers: dict,
        watch: dict,
    ) -> None:
        """Note the forms already open, then watch for this turn's own."""
        if watch.get("task") is not None:
            return
        earlier = await self._open_question_ids(
            http, f"{base_url}/chat/pending-questions", params, headers
        )
        if earlier is not None:
            watch["task"] = asyncio.ensure_future(
                self._watch_questions(base_url, params, headers, earlier)
            )

    async def _watched_lines(
        self, resp: httpx.Response, watch: dict
    ) -> AsyncIterator[str | None]:
        """The stream's lines; once ``watch`` holds a queued turn's question
        watch, yield None when it finds the form that turn opened."""
        lines = resp.aiter_lines().__aiter__()
        while True:
            nxt = asyncio.ensure_future(lines.__anext__())
            try:
                asker = watch.get("task")
                if asker is not None:
                    await asyncio.wait(
                        {nxt, asker}, return_when=asyncio.FIRST_COMPLETED
                    )
                line = await nxt if asker is None or nxt.done() else None
            except StopAsyncIteration:
                return
            finally:
                # Also when the caller interrupts the reply during the wait.
                await stop_read(nxt)
            if asker is not None and line is None:
                watch["asked"] = asker.result()
                yield None
                return
            yield line

    async def chat_completion(
        self, messages: list[dict[str, str]]
    ) -> AsyncIterator[str]:
        watch: dict = {}
        try:
            async for text in self._chat_completion(messages, watch):
                yield text
        finally:
            task = watch.get("task")
            if task is not None:
                task.cancel()

    async def _chat_completion(
        self, messages: list[dict[str, str]], watch: dict
    ) -> AsyncIterator[str]:
        user_messages = [m for m in messages if m["role"] == "user"]
        if not user_messages:
            return

        last_user_message = user_messages[-1]["content"]
        minimal_messages = [
            with_attachments(
                {"role": "user", "content": last_user_message}, self.attachments
            )
        ]

        # Voice-call turns are triggered here (not by the frontend), so unlike a
        # typed turn nobody mints the canonical message ids. Without them llm-bawt
        # emits an EMPTY trigger_message_id on turn_start, which bypasses the
        # frontend's no-double-insert invariant AND the assistant partial→history
        # reconciliation — the live bubble and the reloaded history row get
        # different (non-local) ids that deduplicateMessages can't fold, so BOTH
        # the user and assistant bubbles render twice during a call. Mint the same
        # two ids the typed path sends so the existing reconciliation just works.
        user_message_id = self.user_message_id
        assistant_message_id = self.assistant_message_id
        # The call speaks this turn itself; chat voice must skip it (TASK-2964).
        mark_call_turn(user_message_id)

        body: dict[str, Any] = {
            "model": self.bot if self.bot else (self.model or "default"),
            "messages": minimal_messages,
            "stream": True,
            "temperature": self.temperature,
            "user_message_id": user_message_id,
            "assistant_message_id": assistant_message_id,
            "voice_input": True,
        }
        if self.bot:
            body["bot_id"] = self.bot
        if self.user_id:
            body["user"] = self.user_id
        if self.session_id is not None:
            # llm-bawt validates ownership; this is a requested binding, not
            # authority to access another user's or bot's conversation.
            body["session_id"] = self.session_id
        if self.call_handover_ticket is not None:
            body["call_handover_ticket"] = self.call_handover_ticket
            if self.call_pickup_said:
                body["call_pickup_said"] = self.call_pickup_said
        if self.tts_mode:
            body["tts_mode"] = True
        if self.narrated:
            body["narrated"] = True
        if self.own_narrator:
            body["own_narrator"] = True
            body["narrator_pronoun"] = self.narrator_pronoun
        if self.answered_question_id:
            body["answered_question_id"] = self.answered_question_id
            if self.parent_turn_id:
                body["parent_turn_id"] = self.parent_turn_id
        if not self.include_summaries:
            body["include_summaries"] = False
        # TASK-214: forward animation catalog + avatar visibility so llm-bawt
        # (which is now stateless w.r.t. animations) can pick & render.
        if self.animations:
            body["animations"] = self.animations
        if self.avatar_visible:
            body["avatar_visible"] = True

        # Use the base_url from the OpenAI client so custom server URLs are respected
        base_url = self.endpoint.base_url.rstrip("/")
        url = f"{base_url}/chat/completions"
        headers = {
            **self.endpoint.headers,
            # A plain OpenAI stream drops the animation sidecar. Ask for it as
            # an SSE comment carrying the same JSON (older backends ignore this).
            "X-LLM-Bawt-Extension-Events": "comment",
            # Admission happens before the public OpenAI stream waits for its
            # exact reply. Observe it here so a busy call never waits silently.
            "X-LLM-Bawt-Admission-Events": "comment",
        }

        queued_delivery_id: str | None = None
        queued_bot_id: str | None = None
        queued_user_id: str | None = None
        legacy_receipt = False
        spoken_questions: set[str] = set()
        # The full reply so far, and how much of it was given or told in short. If the
        # lines stop, or leave some of it out, it goes on from there.
        written, covered = "", 0

        def owed() -> str:
            nonlocal covered
            rest, covered = written[covered:], max(covered, len(written))
            return rest

        def sent() -> None:
            if not self.request_sent:
                self.request_sent = True
                if self.on_sent:
                    self.on_sent()

        admitted = False

        def accepted() -> None:
            nonlocal admitted
            if not admitted:
                admitted = True
                if self.on_accepted:
                    self.on_accepted()

        async with client(120) as http:
            async with http.stream(
                "POST", url, json=body, headers=headers, extensions=sent_trace(sent)
            ) as resp:
                sent()
                resp.raise_for_status()
                async for line in self._watched_lines(resp, watch):
                    if line is None:
                        # TASK-3268: the queued agent turn opened a question
                        # form and blocks on it; read it aloud and bind it.
                        call_id, spoken = watch["asked"]
                        self.spoken_question_id = call_id
                        logger.info("Call speaks question %s (queued turn)", call_id)
                        yield spoken
                        return
                    admission_comment = line.startswith(ADMISSION_EVENT)
                    if admission_comment:
                        line = "data: " + line[len(ADMISSION_EVENT) :]
                    elif line.startswith(EXTENSION_EVENT):
                        line = "data: " + line[len(EXTENSION_EVENT) :]
                    if not line.startswith("data: "):
                        continue
                    data_str = line[6:]
                    if data_str == "[DONE]":
                        accepted()  # a refused message never ends this way
                        break
                    try:
                        data = json.loads(data_str)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(data, dict):
                        continue

                    # Terminal in-band failure. A 504 means the turn is still
                    # running, not that it failed.
                    error = data.get("error")
                    if isinstance(error, dict):
                        code = error.get("code")
                        if not admitted and code != 504:
                            # The refusal came after the headers had gone out.
                            # It counts the same as one sent as the status.
                            status = code if isinstance(code, int) else 502
                            raise httpx.HTTPStatusError(
                                f"Refused in the stream: {status}",
                                request=resp.request,
                                response=httpx.Response(status, request=resp.request),
                            )
                        accepted()
                        if code == 504:
                            await self._tell(
                                "Your request is still being processed. Its reply will appear in chat when ready."
                            )
                        else:
                            await self._tell(
                                "I couldn't get a reply to that request.", failed=True
                            )
                        return

                    # A warning says nothing by itself, and a receipt is checked first.
                    if data.get("object") not in (
                        "service.warning",
                        "chat.completion.queued",
                    ):
                        accepted()

                    if data.get("object") == "service.warning" and (
                        "voice_step_unavailable" in (data.get("warnings") or [])
                    ):
                        accepted()
                        await self._tell(
                            "Your message was accepted, but I couldn't get a spoken reply at the next step. "
                            "Check chat for the response.",
                            failed=True,
                        )
                        return

                    if data.get("object") == "service.warning" and (
                        "voice_step_steered" in (data.get("warnings") or [])
                    ):
                        # Cancelled, stopped or merged into a turn spoken elsewhere.
                        accepted()
                        self.settled = True
                        return

                    if data.get("object") == "service.step":
                        if self.on_step and isinstance(data.get("doing"), str):
                            self.on_step(data["doing"], data.get("steps") or [])
                        continue

                    if data.get("object") == "service.narration":
                        if isinstance(told := data.get("told"), int):
                            covered = max(covered, told)
                        if isinstance(say := data.get("say"), str) and say:
                            yield f"{say} "
                        elif data.get("on") is True:
                            await self._set_narrating(True)
                        elif data.get("on") is False:
                            await self._set_narrating(False)
                            if rest := owed():
                                yield rest
                        continue

                    # The app plays it from the turn's own end event.
                    if data.get("object") == "service.animation":
                        continue

                    if data.get("object") == "chat.completion.queued":
                        if data.get(
                            "user_message_id"
                        ) != user_message_id or not data.get("delivery_id"):
                            raise ValueError(
                                "Queued voice receipt does not match the original message"
                            )
                        legacy_receipt = not admission_comment
                        queued_delivery_id = data["delivery_id"]
                        queued_bot_id = data.get("bot_id") or self.bot
                        queued_user_id = data.get("user_id") or self.user_id
                        if self.bot and queued_bot_id != self.bot:
                            raise ValueError(
                                "Queued voice receipt changed the selected bot"
                            )
                        if self.user_id and queued_user_id != self.user_id:
                            raise ValueError(
                                "Queued voice receipt changed the selected user"
                            )
                        accepted()
                        wait_reason = data.get("wait_reason")
                        held = (
                            isinstance(wait_reason, dict)
                            and wait_reason.get("kind") == "system_hold"
                        )
                        if legacy_receipt and (
                            held
                            or data.get("busy") is True
                            and data.get("steer_capable") is not True
                        ):
                            # A legacy receipt cannot promise this delivery
                            # stays its own turn, and its /reply may be a
                            # steered target's whole answer: notice only.
                            notice = (
                                "This bot is on hold. Your message is queued; its reply will appear in chat."
                                if held
                                else "This bot is busy. Your message is queued; its reply will appear in chat."
                            )
                            await self._tell(notice)
                            return
                        # TASK-3212: on the admission wire a busy or held bot
                        # is not an answer. Keep observing: llm-bawt pins the
                        # row as its own turn and streams its exact reply
                        # (bounded, with keepalives). Observation never
                        # cancels or resubmits the delivery, which llm-bawt owns.
                        # TASK-3268: a legacy receipt is watched after the
                        # stream ends, by the /reply wait below.
                        if not legacy_receipt:
                            await self._start_question_watch(
                                http,
                                base_url,
                                {"bot_id": queued_bot_id, "user_id": queued_user_id},
                                headers,
                                watch,
                            )
                        continue
                    choices = data.get("choices") or []
                    if not choices:
                        continue
                    if choices[0].get("finish_reason") == "cancelled":
                        # The caller's newer request ended this one: not a lost reply.
                        self.settled = self.replaced = True
                    delta = choices[0].get("delta") or {}
                    content = delta.get("content")
                    if content:
                        self.written.add(content)
                    if content and self.own_narrator and self.narrating is None:
                        await self._set_narrating(False)
                    if content and self.own_narrator:
                        written += content
                        if not self.narrating and (rest := owed()):
                            yield rest
                    elif content:
                        yield content
                    # TASK-3251: the one tool that is speech: a question form
                    # is read aloud so the caller can answer by voice.
                    for call in delta.get("tool_calls") or []:
                        function = (
                            call.get("function") if isinstance(call, dict) else None
                        )
                        if (
                            not isinstance(function, dict)
                            or function.get("name") != QUESTION_TOOL
                        ):
                            continue
                        call_id = call.get("id") or f"question-{len(spoken_questions)}"
                        if call_id in spoken_questions:
                            continue
                        spoken = spoken_question(function.get("arguments"))
                        if spoken:
                            spoken_questions.add(call_id)
                            self.spoken_question_id = call_id
                            # TASK-3268: so "it said the words" is checkable.
                            logger.debug("Call speaks question %s: %s", call_id, spoken)
                            yield f" {spoken} "

            if self.narrating and any(map(str.isalnum, rest := owed())):
                await self._set_narrating(False)
                yield rest

            if queued_delivery_id and legacy_receipt:
                # The HTTP stream is only an admission receipt, not an answer.
                # Wait for the exact reply without speaking or displaying a
                # synthetic assistant message in the transcript.
                deadline = asyncio.get_running_loop().time() + 120
                if not queued_bot_id or not queued_user_id:
                    # Older admission receipts lack resolved scope. Look up the
                    # exact delivery; never guess the backend's default bot/user.
                    detail_url = f"{base_url}/inter-bot-deliveries/{queued_delivery_id}"
                    try:
                        detail_response = await http.get(detail_url, headers=headers)
                        detail_response.raise_for_status()
                    except httpx.HTTPError:
                        await self._tell(
                            "Your request was accepted, but I can't verify its reply yet. Check chat for the answer."
                        )
                        return
                    detail = detail_response.json()
                    author = detail.get("author") or {}
                    if (
                        detail.get("delivery_id") != queued_delivery_id
                        or detail.get("user_message_id") != user_message_id
                        or author.get("entity_type") != "user"
                    ):
                        raise ValueError(
                            "Queued voice delivery identity does not match"
                        )
                    resolved_bot = detail.get("target_bot_id")
                    resolved_user = author.get("entity_id")
                    if (
                        queued_bot_id
                        and queued_bot_id != resolved_bot
                        or queued_user_id
                        and queued_user_id != resolved_user
                    ):
                        raise ValueError("Queued voice delivery changed scope")
                    queued_bot_id, queued_user_id = resolved_bot, resolved_user
                if (
                    not isinstance(queued_bot_id, str)
                    or not queued_bot_id
                    or not isinstance(queued_user_id, str)
                    or not queued_user_id
                ):
                    raise ValueError(
                        "Queued voice delivery lacks resolved bot/user identity"
                    )
                params = {
                    "bot_id": queued_bot_id,
                    "user_id": queued_user_id,
                    "user_message_id": user_message_id,
                }
                reply_url = (
                    f"{base_url}/inter-bot-deliveries/{queued_delivery_id}/reply"
                )
                # TASK-3268: an agent turn that asks a question form blocks on
                # the answer, so its reply never arrives here. Forms already
                # open before this turn are not its question.
                await self._start_question_watch(
                    http,
                    base_url,
                    {"bot_id": queued_bot_id, "user_id": queued_user_id},
                    headers,
                    watch,
                )
                while True:
                    asker = watch.get("task")
                    if asker is not None and asker.done():
                        call_id, spoken = asker.result()
                        self.spoken_question_id = call_id
                        logger.info("Call speaks question %s (queued turn)", call_id)
                        yield spoken
                        return
                    try:
                        result = await http.get(
                            reply_url, params=params, headers=headers
                        )
                        result.raise_for_status()
                    except httpx.HTTPError:
                        await self._tell(
                            "Your request was accepted, but I can't verify its reply yet. Check chat for the answer."
                        )
                        return
                    receipt = result.json()
                    if receipt.get("delivery_id") != queued_delivery_id:
                        raise ValueError("Voice reply receipt changed identity")
                    status = receipt.get("status")
                    if status == "DELIVERED" and isinstance(
                        receipt.get("response_text"), str
                    ):
                        if receipt["response_text"]:
                            yield receipt["response_text"]
                        return
                    if status in {"FAILED", "CANCELLED", "UNRESOLVED"}:
                        await self._tell(
                            "I couldn't get a reply to that request.", failed=True
                        )
                        return
                    if asyncio.get_running_loop().time() >= deadline:
                        await self._tell(
                            "Your request is still being processed. Its reply will appear in chat when ready."
                        )
                        return
                    if asker is not None:
                        # A question form ends the wait as soon as it opens.
                        await asyncio.wait({asker}, timeout=1)
                    else:
                        await asyncio.sleep(1)


def exception_has_cause(exc: BaseException, target_type: type[BaseException]) -> bool:
    current: BaseException | None = exc
    while current is not None:
        if isinstance(current, target_type):
            return True
        current = current.__cause__ or current.__context__
    return False


LOST_REPLY_NOTICE = "I couldn't get a reply to that request."
NOT_SENT_NOTICE = "That wasn't sent. It's in the message box, so you can send it again."
LLM_CONNECT_RETRY_DELAY_S = 2.0


async def stream_with_retry(
    open_stream: Callable[[], Any],
    seen: list[int],
    ended: Callable[[], bool],
):
    """Yield the LLM stream, reopening it once if the first connect fails.

    A brief app restart refuses the connection before anything was streamed,
    so one retry is safe. ``seen[0]`` counts raw chunks, letting the caller
    tell an empty stream from a reply whose text was all filtered out.
    A call that ``ended`` during the wait doesn't retry.
    """
    for attempt in (1, 2):
        try:
            async for chunk in open_stream():
                seen[0] += 1
                yield chunk
            return
        except Exception as exc:
            if (
                attempt == 2
                or seen[0]
                or not exception_has_cause(exc, httpx.ConnectError)
            ):
                raise
            logger.warning("LLM connect failed; retrying once.", exc_info=exc)
            await asyncio.sleep(LLM_CONNECT_RETRY_DELAY_S)
            if ended():
                raise asyncio.CancelledError from exc


def http_status(exc: BaseException) -> int | None:
    current: BaseException | None = exc
    while current is not None:
        if isinstance(current, httpx.HTTPStatusError):
            return current.response.status_code
        current = current.__cause__ or current.__context__
    return None


def refused_before_admission(exc: BaseException) -> bool:
    """llm-bawt answered the request itself with 429/503: nothing was admitted."""
    return http_status(exc) in (429, 503)
