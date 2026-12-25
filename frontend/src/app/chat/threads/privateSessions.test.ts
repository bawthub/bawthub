import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { runResumeScan } from "../history/resumeScan";
import { liveTurnMessages, liveTurns, trackRunningTurns } from "../turns/liveTurns";
import type { RunningTurnRow } from "../turnLogs";
import { hydrateActiveTurnsForDisplayedThreads } from "../useActiveTurnsReconcile";
import { useChatStore } from "../useChatStore";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "./currentDisplayedThread";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const PROMPT = "plum lantern prompt";
const REPLY = "plum lantern reply";
let n = 0;
let bot = "";
beforeEach(() => {
  bot = `private-sessions-${++n}`;
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, liveTurnInfo: {}, turnCompletions: {} });
  __resetCurrentDisplayedThreadForTests();
});

const session = () => `${bot}-session`;
const messages = () => useChatStore.getState().getBotState(bot).messages;

/** One turn as the server streams it; `private` rides on every event. */
function send(types: string[], isPrivate: boolean) {
  const shared = {
    bot_id: bot, user_id: "user", turn_id: `${bot}-turn`, trigger_message_id: `${bot}-prompt`,
    assistant_message_id: `${bot}-reply`, session_id: session(), ts: 100, ...(isPrivate ? { private: true } : {}),
  };
  const events: Record<string, object> = {
    turn_start: { role: "user", content: PROMPT },
    text_delta: { delta: REPLY, text_offset: 0 },
    turn_complete: { status: "completed", response_text: REPLY },
  };
  for (const type of types) dispatchUnifiedEvent(JSON.stringify({ _type: type, ...shared, ...events[type] }), "user");
}

const WHOLE = ["turn_start", "text_delta", "turn_complete"];

test("a private turn stays out of the continuous chat, mounted or not", () => {
  for (const mounted of [false, true]) {
    if (mounted) setCurrentDisplayedThread(bot, null);
    send(["turn_start", "text_delta"], true);
    assert.equal(liveTurnMessages(bot, null).size, 0);
    assert.equal(liveTurns(bot).length, 1); // the bot still counts as busy
    send(["turn_complete"], true);
    assert.deepEqual(messages(), []);
    assert.equal(liveTurns(bot).length, 0);
    bot = `${bot}-again`;
  }
});

test("its own pane, and an ordinary turn in the continuous chat, show as before", () => {
  setCurrentDisplayedThread(bot, session());
  send(["turn_start"], true);
  assert.equal(liveTurnMessages(bot, session()).size, 1);
  send(["text_delta", "turn_complete"], true);
  assert.deepEqual(messages().map((message) => message.content), [PROMPT, REPLY]);

  bot = `${bot}-ordinary`;
  setCurrentDisplayedThread(bot, null);
  send(WHOLE, false);
  assert.deepEqual(messages().map((message) => message.content), [PROMPT, REPLY]);
});

test("a reload mid-reply resumes an ordinary turn and leaves a private one out", async () => {
  const original = globalThis.fetch;
  try {
    for (const isPrivate of [true, false]) {
      bot = `${bot}-${isPrivate}`;
      const row = {
        id: `${bot}-turn`, bot_id: bot, user_id: "user", status: "streaming", trigger_message_id: `${bot}-prompt`,
        user_prompt: PROMPT, session_id: session(), private: isPrivate, created_at: "2026-01-01T00:00:00Z",
      } satisfies RunningTurnRow;
      const asked: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        asked.push(String(input));
        if (String(input).includes("/history/around")) {
          return Response.json({ messages: [{ id: row.trigger_message_id, role: "user", content: PROMPT }] });
        }
        return Response.json(String(input).includes("/turn-logs/") ? { ...row, response: REPLY } : { turns: [row] });
      }) as typeof fetch;

      setCurrentDisplayedThread(bot, null);
      const { isResuming } = await runResumeScan({
        selectedBot: bot, selectedUser: "user", isAgent: true, mappedMessages: [], unlockAndFollow: () => {},
      });
      await hydrateActiveTurnsForDisplayedThreads();
      trackRunningTurns([row]);

      assert.equal(isResuming, !isPrivate);
      assert.equal(liveTurnMessages(bot, null).size, isPrivate ? 0 : 1);
      assert.deepEqual(messages().map((message) => message.content), isPrivate ? [] : [PROMPT]);
      assert.equal(asked.some((url) => url.includes("/history/around")), false);
      const { partialResponseByUserMsgId } = useChatStore.getState().getBotState(bot);
      assert.deepEqual(Object.values(partialResponseByUserMsgId), isPrivate ? [] : [REPLY]);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("a reload mid-reply inside a thread resumes that thread's turn only", async () => {
  const original = globalThis.fetch;
  try {
    for (const isPrivate of [true, false]) {
      bot = `${bot}-${isPrivate}`;
      const row = (name: string, sessionId?: string) => ({
        id: `${bot}-${name}`, bot_id: bot, user_id: "user", status: "streaming", trigger_message_id: `${bot}-${name}-prompt`,
        user_prompt: isPrivate ? "" : PROMPT, session_id: sessionId, private: isPrivate, created_at: "2026-01-01T00:00:00Z",
      });
      const rows = [row("elsewhere", "another-session"), row("unnamed"), row("mine", session())];
      const asked: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        asked.push(String(input));
        return Response.json(String(input).includes("/turn-logs/") ? { ...rows[2], response: REPLY } : { turns: rows });
      }) as typeof fetch;

      setCurrentDisplayedThread(bot, session());
      const prompt = { id: `${bot}-mine-prompt`, role: "user" as const, content: PROMPT, timestamp: 1 };
      useChatStore.getState().setMessages(bot, [prompt]);
      const { pendingTurnTriggerMsgIds } = await runResumeScan({
        selectedBot: bot, selectedUser: "user", threadId: session(), isAgent: false,
        mappedMessages: [prompt], unlockAndFollow: () => {},
      });

      assert.deepEqual(pendingTurnTriggerMsgIds, [prompt.id]);
      assert.deepEqual([...liveTurnMessages(bot, session()).values()], [prompt.id]);
      assert.deepEqual(messages().map((message) => message.content), [PROMPT]);
      assert.deepEqual(useChatStore.getState().getBotState(bot).partialResponseByUserMsgId, { [prompt.id]: REPLY });
      assert.deepEqual(asked.filter((url) => url.includes("/turn-logs/")), [`/api/chat/turn-logs/${bot}-mine`]);
    }
  } finally {
    globalThis.fetch = original;
  }
});
