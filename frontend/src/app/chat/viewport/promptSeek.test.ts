import { test } from "node:test";
import assert from "node:assert/strict";
import type { Message } from "../useChatStore";
import { normalizeHistoryPayload } from "../history/normalize";
import { projectInterruptTimeline } from "../interruptTimeline";
import {
  PromptSeekOwner,
  findPromptBeyond,
  isNavigationTarget,
  isHumanPrompt,
  seekPrompt,
  type HistoryPageOutcome,
  type PromptSeekDirection,
  type PromptSeekSource,
} from "./promptSeek";

const user = (id: string) => ({ id, role: "user", content: id,
  author: { entityType: "user", entityId: "u" } }) as Message;
const bot = (id: string) => ({ id, role: "assistant", content: id }) as Message;
/** A bot-authored input stored as role "user" (inter-bot delivery). */
const delivery = (id: string) => ({ id, role: "user", content: id,
  author: { entityType: "bot", entityId: "rook" } }) as Message;

test("isHumanPrompt: only user-authored, non-scheduled user rows", () => {
  assert.equal(isHumanPrompt(user("u")), true);
  assert.equal(isHumanPrompt(delivery("d")), false);
  assert.equal(isHumanPrompt({ ...user("s"), scheduler: { kind: "wakeup" } } as unknown as Message), false);
  assert.equal(isHumanPrompt({ id: "x", role: "user", content: "x" } as Message), false);
  assert.equal(isHumanPrompt({ ...user("n"), id: undefined } as unknown as Message), false);
  assert.equal(isHumanPrompt(bot("b")), false);
});

test("TASK-2394: Message mode visits assistant and bot-authored inputs; Prompt stays human-only", () => {
  const messages = [user("u"), bot("answer"), delivery("delivery"), bot("reply")];
  assert.equal(findPromptBeyond(messages, "u", "next", "messages"), "answer");
  assert.equal(findPromptBeyond(messages, "answer", "next", "messages"), "delivery");
  assert.equal(findPromptBeyond(messages, "reply", "previous", "messages"), "delivery");
  assert.equal(findPromptBeyond(messages, "reply", "previous", "prompts"), "u");
  assert.equal(isNavigationTarget({ id: "tool", role: "tool", content: "x" } as unknown as Message, "messages"), false);
});

const wakeup = { ...user("wake"), scheduler: {
  schedule_id: "schedule", occurrence_id: "occurrence", scheduled_for: "2026-01-01T00:00:00Z",
} };
const continuation = { ...user("ops"), content: '[LLM_BAWT_MCP_TOOL_RESULT]\n{"kind": "mcp_tool_result", "tool_name": "ops_run"}' };
const tool = { id: "tool", role: "tool", content: "x" } as unknown as Message;

test("Turns steps over replies and ops cards in both directions without changing other modes", () => {
  const messages = [user("u"), bot("answer"), delivery("delivery"), tool, continuation, wakeup, bot("reply")];
  assert.equal(findPromptBeyond(messages, "u", "next", "turns"), "delivery");
  assert.equal(findPromptBeyond(messages, "delivery", "next", "turns"), "wake");
  assert.equal(findPromptBeyond(messages, "reply", "previous", "turns"), "wake");
  assert.equal(findPromptBeyond(messages, "wake", "previous", "turns"), "delivery");
  assert.equal(findPromptBeyond(messages, "delivery", "previous", "turns"), "u");
  assert.equal(findPromptBeyond(messages, "wake", "next", "turns"), null);
  assert.equal(findPromptBeyond(messages, "reply", "previous", "prompts"), "u");
  assert.equal(findPromptBeyond(messages, "wake", "previous", "messages"), "ops");
});

test("Turns accepts user-role backfill but skips entries without an addressable input", () => {
  assert.equal(isNavigationTarget({ id: "legacy", role: "user", content: "legacy input" }, "turns"), true);
  assert.equal(isNavigationTarget({ ...user("absent"), id: undefined }, "turns"), false);
  const persistedSteer = { ...user("steer"), interruptSourceMessageId: "u" };
  assert.equal(isNavigationTarget(persistedSteer, "turns"), false);
  assert.equal(isNavigationTarget(persistedSteer, "prompts"), true);
  assert.equal(isNavigationTarget({ ...delivery("live-steer"), steerTurnId: "turn" }, "turns"), false);
  const approvalNotice: Message["approvalNotice"] = { requestId: "req", kind: "APPROVAL_REQUEST", available: false, detail: null };
  assert.equal(isNavigationTarget({ ...user("notice"), approvalNotice }, "turns"), false);
  assert.equal(isNavigationTarget({ ...user("setup"), author: { ...user("setup").author!,
    entityType: "system", entityId: "setup-orientation" } }, "turns"), false);
  const scheduler = { schedule_id: "s", occurrence_id: "r", scheduled_for: "2026-01-01T00:00:00Z" };
  assert.equal(isNavigationTarget({ ...delivery("own-wakeup"), scheduler }, "turns"), true);
  assert.equal(isNavigationTarget({ ...delivery("reminder"), scheduler: { ...scheduler, for_user: true } }, "turns"), false);
});

test("a live steer with no text position is still skipped after history reload", () => {
  const liveSteer = { ...delivery("steer"), steerTurnId: "active-turn" };
  const [storedSteer, queued] = normalizeHistoryPayload({ messages: [
    { id: liveSteer.id, role: "user", content: "steered into active turn", timestamp: 1,
      interrupt_source_message_id: "trigger", interrupt_content_offset: null },
    { id: "queued", role: "user", content: "queued a new turn", timestamp: 2 },
  ] }).messages;
  assert.equal(isNavigationTarget(liveSteer, "turns"), false);
  assert.equal(isNavigationTarget(storedSteer, "turns"), false);
  assert.equal(isNavigationTarget(queued, "turns"), true);
  assert.deepEqual(projectInterruptTimeline([user("trigger"), storedSteer]).visibleMessages.map((message) => message.id),
    ["trigger", "steer"], "unknown position must still render as a top-level message");
});

test("Turns reuses history paging and skips pages without a turn start", async () => {
  const messages = [delivery("delivery"), bot("answer"), continuation, wakeup];
  const older = pager(messages, 3, 4, 1);
  assert.deepEqual(await seekPrompt(older.source, "wake", "previous", undefined, "turns"), { kind: "found", messageId: "delivery" });
  assert.deepEqual(older.calls, ["previous", "previous", "previous"]);
  const newer = pager(messages, 0, 1, 1);
  assert.deepEqual(await seekPrompt(newer.source, "delivery", "next", undefined, "turns"), { kind: "found", messageId: "wake" });
  assert.deepEqual(newer.calls, ["next", "next", "next"]);
});

test("TASK-2394: Message mode pages into an assistant-only history page", async () => {
  const p = pager([bot("earlier"), bot("current")], 1, 2, 1);
  assert.deepEqual(await seekPrompt(p.source, "current", "previous", undefined, "messages"), { kind: "found", messageId: "earlier" });
  assert.deepEqual(p.calls, ["previous"]);
});

test("TASK-2394: Message mode preserves failed/stale history outcomes", async () => {
  const messages = [bot("current")];
  for (const outcome of ["failed", "stale"] as const) {
    const source: PromptSeekSource = { getMessages: () => messages, hasMorePages: () => true, loadPage: async () => outcome };
    assert.deepEqual(await seekPrompt(source, "current", "previous", undefined, "messages"), { kind: outcome === "failed" ? "failed" : "interrupted" });
  }
});

test("isHumanPrompt: approval continuations are not prompts", () => {
  const mcp = { ...user("m"), content: '[LLM_BAWT_MCP_TOOL_RESULT]\n{"kind": "mcp_tool_result", "tool_name": "ops_run"}' } as Message;
  assert.equal(isHumanPrompt(mcp), false);
  assert.equal(isHumanPrompt({ ...user("t"), content: "run [LLM_BAWT_MCP_TOOL_RESULT] later" } as Message), true);
});

test("seekPrompt: pages past bot-authored user rows to a human prompt", async () => {
  const all = [user("u1"), delivery("d1"), bot("b1"), delivery("d2"), bot("b2"), user("u2")];
  const p = pager(all, 4, 6, 2);
  assert.deepEqual(await seekPrompt(p.source, "u2", "previous"), { kind: "found", messageId: "u1" });
  assert.equal(findPromptBeyond(all, "u2", "previous"), "u1");
});

/** Fake pager over a fixed transcript: `window` is the loaded slice. */
function pager(all: Message[], start: number, end: number, pageSize: number,
  fail: Partial<Record<PromptSeekDirection, number>> = {}) {
  let lo = start;
  let hi = end;
  const calls: PromptSeekDirection[] = [];
  const source: PromptSeekSource = {
    getMessages: () => all.slice(lo, hi),
    hasMorePages: (d) => (d === "previous" ? lo > 0 : hi < all.length),
    loadPage: async (d): Promise<HistoryPageOutcome> => {
      calls.push(d);
      if (fail[d] !== undefined && calls.filter((c) => c === d).length > fail[d]!) return "failed";
      if (d === "previous") lo = Math.max(0, lo - pageSize);
      else hi = Math.min(all.length, hi + pageSize);
      return "loaded";
    },
  };
  return { source, calls, window: () => all.slice(lo, hi).map((m) => m.id) };
}

test("findPromptBeyond: nearest prompt either side, null at the edge or unknown id", () => {
  const msgs = [user("u1"), bot("b1"), user("u2"), bot("b2"), bot("b3")];
  assert.equal(findPromptBeyond(msgs, "b3", "previous"), "u2");
  assert.equal(findPromptBeyond(msgs, "u2", "previous"), "u1");
  assert.equal(findPromptBeyond(msgs, "u1", "previous"), null);
  assert.equal(findPromptBeyond(msgs, "b1", "next"), "u2");
  assert.equal(findPromptBeyond(msgs, "u2", "next"), null);
  assert.equal(findPromptBeyond(msgs, "missing", "previous"), null);
});

test("seekPrompt: earlier prompt already loaded jumps without paging", async () => {
  const all = [user("u1"), bot("b1"), user("u2"), bot("b2")];
  const p = pager(all, 0, 4, 2);
  assert.deepEqual(await seekPrompt(p.source, "b2", "previous"), { kind: "found", messageId: "u2" });
  assert.equal(p.calls.length, 0);
});

test("seekPrompt: only hasMore loads one older page and lands on its prompt", async () => {
  const all = [bot("b0"), user("u1"), bot("b1"), bot("b2")];
  const p = pager(all, 2, 4, 2);
  assert.deepEqual(await seekPrompt(p.source, "b1", "previous"), { kind: "found", messageId: "u1" });
  assert.deepEqual(p.calls, ["previous"]);
});

test("seekPrompt: a run of bot-only pages does not stall the search", async () => {
  const all = [user("u1"), ...Array.from({ length: 9 }, (_, i) => bot(`b${i}`)), user("u2")];
  const p = pager(all, 10, 11, 2);
  assert.deepEqual(await seekPrompt(p.source, "u2", "previous"), { kind: "found", messageId: "u1" });
  assert.equal(p.calls.length, 5);
});

test("seekPrompt: exhausted history with no earlier prompt reports exhausted", async () => {
  const all = [bot("b0"), bot("b1"), user("u1")];
  const p = pager(all, 2, 3, 1);
  assert.deepEqual(await seekPrompt(p.source, "u1", "previous"), { kind: "exhausted" });
  assert.equal(p.calls.length, 2);
});

test("seekPrompt: pager reporting exhausted ends the seek", async () => {
  const source: PromptSeekSource = {
    getMessages: () => [user("u1")],
    hasMorePages: () => true,
    loadPage: async () => "exhausted",
  };
  assert.deepEqual(await seekPrompt(source, "u1", "previous"), { kind: "exhausted" });
});

test("seekPrompt: a failed page stops with failed and keeps what was loaded", async () => {
  const all = [user("u1"), bot("b0"), bot("b1"), bot("b2")];
  const p = pager(all, 3, 4, 1, { previous: 1 });
  assert.deepEqual(await seekPrompt(p.source, "b2", "previous"), { kind: "failed" });
  assert.deepEqual(p.window(), ["b1", "b2"]);
});

test("seekPrompt: busy or stale pager interrupts instead of firing another fetch", async () => {
  for (const outcome of ["busy", "stale"] as const) {
    let calls = 0;
    const source: PromptSeekSource = {
      getMessages: () => [bot("b1")],
      hasMorePages: () => true,
      loadPage: async () => { calls += 1; return outcome; },
    };
    assert.deepEqual(await seekPrompt(source, "b1", "previous"), { kind: "interrupted" });
    assert.equal(calls, 1);
  }
});

test("seekPrompt: window replaced mid-seek (origin row gone) interrupts", async () => {
  let messages = [bot("b1")];
  const source: PromptSeekSource = {
    getMessages: () => messages,
    hasMorePages: () => true,
    loadPage: async () => { messages = [user("other")]; return "loaded"; },
  };
  assert.deepEqual(await seekPrompt(source, "b1", "previous"), { kind: "interrupted" });
});

test("seekPrompt: page cap is a hang guard", async () => {
  let calls = 0;
  const source: PromptSeekSource = {
    getMessages: () => [bot("b1")],
    hasMorePages: () => true,
    loadPage: async () => { calls += 1; return "loaded"; },
  };
  assert.deepEqual(await seekPrompt(source, "b1", "previous", 3), { kind: "interrupted" });
  assert.equal(calls, 3);
});

test("seekPrompt: next pages forward through a windowed view", async () => {
  const all = [user("u1"), bot("b1"), bot("b2"), bot("b3"), user("u2")];
  const p = pager(all, 0, 2, 2);
  assert.deepEqual(await seekPrompt(p.source, "u1", "next"), { kind: "found", messageId: "u2" });
  assert.deepEqual(p.calls, ["next", "next"]);
});

test("seekPrompt: sequential presses walk back to the very first prompt", async () => {
  const all = [user("u1"), bot("b1"), bot("b2"), user("u2"), bot("b3"), bot("b4"), user("u3")];
  const p = pager(all, 6, 7, 2);
  const visited: string[] = [];
  let from = "u3";
  for (;;) {
    const result = await seekPrompt(p.source, from, "previous");
    if (result.kind !== "found") { assert.equal(result.kind, "exhausted"); break; }
    visited.push(result.messageId);
    from = result.messageId;
  }
  assert.deepEqual(visited, ["u2", "u1"]);
});

/** Mirrors usePromptNavigation.go: owner gates whether a seek result may jump. */
test("PromptSeekOwner: newer intent supersedes a pending seek (r1 B1 interleaving)", async () => {
  const all = [user("u0"), bot("b0"), user("u1"), bot("b1"), user("u2")];
  let lo = 2;
  let release!: () => void;
  const source: PromptSeekSource = {
    getMessages: () => all.slice(lo),
    hasMorePages: (d) => d === "previous" && lo > 0,
    loadPage: () => new Promise((resolve) => { release = () => { lo = 0; resolve("loaded"); }; }),
  };
  const owner = new PromptSeekOwner();
  const jumps: string[] = [];
  const seek = owner.begin("previous")!;
  const pending = seekPrompt(source, "u1", "previous").then((r) => {
    if (seek.isCurrent() && r.kind === "found") jumps.push(r.messageId);
  });
  // A repeat Previous coalesces; nothing new starts.
  assert.equal(owner.begin("previous"), null);
  // Next to a loaded prompt is new intent: the local jump cancels the seek.
  owner.cancel();
  jumps.push(findPromptBeyond(source.getMessages(), "u1", "next")!);
  release();
  await pending;
  assert.deepEqual(jumps, ["u2"]);
});

test("PromptSeekOwner: follow-latest cancel orphans the seek; a fresh seek may start", () => {
  const owner = new PromptSeekOwner();
  const first = owner.begin("previous")!;
  owner.cancel();
  assert.equal(first.isCurrent(), false);
  const second = owner.begin("previous")!;
  assert.equal(second.isCurrent(), true);
  first.finish(); // stale finish must not clear the live seek
  assert.equal(owner.begin("previous"), null);
});
