import assert from "node:assert/strict";
import test from "node:test";
import { useChatStore } from "./useChatStore";
import { viewerTimeZone } from "./timeline/timelineApi";
import { dispatchUnifiedEvent } from "./useUnifiedEventStream";
import { resumeQuery } from "./stream/resumeCursor";

test("no-op bot updates preserve root identity and notify no subscribers", () => {
  const bot = "cleanup-noop";
  useChatStore.setState({ bots: {} });
  useChatStore.getState().setMessages(bot, []);
  const before = useChatStore.getState();
  let notifications = 0;
  const unsubscribe = useChatStore.subscribe(() => notifications++);
  try {
    before.appendMessages(bot, []);
    before.updateToolCallByToolUseId(bot, "missing", { status: "completed" });
    before.resolvePendingActivity(bot);
    before.clearPartialResponse(bot, "missing");
    assert.equal(useChatStore.getState(), before);
    assert.equal(notifications, 0);
    before.setPartialResponse(bot, "user-1", "new text");
    assert.equal(notifications, 1);
    assert.equal(useChatStore.getState().getBotState(bot).partialResponseByUserMsgId["user-1"], "new text");
  } finally {
    unsubscribe();
  }
});

test("viewer zone preserves valid IANA zones and falls back to UTC", (t) => {
  t.mock.method(Intl, "DateTimeFormat", () => ({ resolvedOptions: () => ({ timeZone: "Asia/Tokyo" }) }));
  assert.equal(viewerTimeZone(), "Asia/Tokyo");
  t.mock.method(Intl, "DateTimeFormat", () => ({ resolvedOptions: () => ({ timeZone: "" }) }));
  assert.equal(viewerTimeZone(), "UTC");
  t.mock.method(Intl, "DateTimeFormat", () => { throw new Error("Intl unavailable"); });
  assert.equal(viewerTimeZone(), "UTC");
});

test("dispatch parses a cursor-carrying event once, and malformed frames are diagnosed", (t) => {
  const parse = t.mock.method(JSON, "parse");
  dispatchUnifiedEvent('{"_type":"cleanup_unknown","cursor":["events:cleanup","11-0"]}');
  assert.equal(parse.mock.callCount(), 1);
  assert.match(resumeQuery(), /events%3Acleanup/);
  const warn = t.mock.method(console, "warn", () => {});
  assert.doesNotThrow(() => dispatchUnifiedEvent("{not-json"));
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(warn.mock.calls[0].arguments[0], "[chat] unified event dispatch failed");
});

test("handler exceptions remain isolated but are diagnosed and advance the cursor", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { dispatchEvent: () => { throw new Error("handler failure"); } },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const warn = t.mock.method(console, "warn", () => {});
  dispatchUnifiedEvent('{"_type":"bot_profile_changed","bot_id":"cleanup","cursor":["events:failed","12-0"]}');
  assert.equal(warn.mock.callCount(), 1);
  assert.match(resumeQuery(), /events%3Afailed/);
});
