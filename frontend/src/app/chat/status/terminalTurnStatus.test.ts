import assert from "node:assert/strict";
import test from "node:test";
import type { ToolActivityCall } from "../activity/agentActivity";
import type { TurnActivity } from "../reasoning/turnActivity";
import { composerTurnStatus } from "./composerTurnStatus";
import { trackTurnStatus, type TerminalTurnEvent } from "./terminalTurnStatus";

const T = 1_800_000_000;
const event = (fields: object) => ({ turn_id: "t1", trigger_message_id: "u1", bot_id: "sample-bot", user_id: "sample-user", ts: T, ...fields }) as unknown as TerminalTurnEvent;
const tool = (id: string, stage: string, fields: object = {}) => event({
  _type: "tool_event", event: stage, tool_name: "Bash", call_id: id, tool_use_id: id, iteration: 1, arguments: { description: `Step ${id}` }, ...fields,
});
const phase = (name: string, fields: object = {}) => event({ _type: "upstream_status", state: name, phase: name, since: T, ...fields });
const after = (...events: TerminalTurnEvent[]) => {
  const turn = trackTurnStatus();
  events.forEach(turn.feed);
  return turn.current((T + 14) * 1000);
};

test("the terminal says what the composer chip says for the same turn", () => {
  const idle: TurnActivity = { parts: [], calls: [], ordered: false };
  const thought: TurnActivity = { ...idle, parts: [{ kind: "reasoning", key: "r", text: "", offset: null }] };
  const running = { key: "a", callId: "a", turnId: "t1", messageId: "u1", createdAt: new Date(T * 1000).toISOString(), index: 0, iteration: 1,
    name: "Bash", arguments: { description: "Step a" }, result: null, status: "pending" } as ToolActivityCall;
  const live = (name: string) => ({ botId: "sample-bot", turnId: "t1", userMessageId: "u1", text: "", state: name, phase: name, since: T, updatedAt: T * 1000 }) as never;
  const cases: [TerminalTurnEvent[], TurnActivity, never | null, boolean][] = [
    [[phase("waiting_model")], idle, live("waiting_model"), false],
    [[phase("reasoning")], idle, live("reasoning"), false],
    [[phase("compacting")], idle, live("compacting"), false],
    [[phase("stalled")], idle, live("stalled"), false],
    [[phase("retrying")], idle, live("retrying"), false],
    [[phase("reasoning"), event({ _type: "reasoning_delta" }), phase("streaming")], thought, null, false],
    [[event({ _type: "text_delta" })], idle, null, true],
    [[tool("a", "tool_start")], { ...idle, calls: [running] }, null, false],
    [[event({ _type: "text_delta" }), tool("a", "tool_start")], { ...idle, calls: [running] }, null, true],
    [[tool("a", "tool_start"), tool("a", "tool_end")], { ...idle, calls: [{ ...running, status: "completed" }] }, null, false],
    [[tool("a", "tool_start"), event({ _type: "tool_approval_required", request_id: "r" })], { ...idle, calls: [running], waiting: "approval" }, null, false],
  ];
  for (const [events, activity, p, writing] of cases) {
    const web = composerTurnStatus({ activity, phase: p, writing, now: (T + 14) * 1000 });
    const shown = after(...events);
    assert.deepEqual([shown?.label, shown?.shortLabel, shown?.tone], [web.label, web.shortLabel, web.tone], web.label);
  }
});

test("a call withdrawn while it was being written leaves the line", () => {
  const written = tool("a", "tool_start", { pending: true, args_seq: 0 });
  assert.equal(after(tool("b", "tool_start"), written, tool("a", "tool_withdrawn", { arguments: undefined }))?.label,
    after(tool("b", "tool_start"))?.label);
});

test("a running tool's clock starts when the server started it", () => {
  assert.equal(after(tool("a", "tool_start"))?.elapsed, "0:14");
  assert.equal(after(tool("a", "tool_start", { exec_tracked: true }), tool("a", "tool_executing", { ts: T + 10 }))?.elapsed, "0:04");
});

test("the awaited message's turn goes first, and an ended turn never comes back", () => {
  const turn = trackTurnStatus();
  turn.feed(tool("mine", "tool_start"));
  turn.feed(tool("other", "tool_start", { turn_id: "t2", trigger_message_id: "u2" }));
  const now = T * 1000;
  assert.equal(turn.current(now)?.shortLabel, "Step other");
  turn.follow("u1");
  assert.equal(turn.current(now)?.shortLabel, "Step mine");
  for (const id of ["t1", "t2"]) turn.feed(event({ _type: "turn_complete", turn_id: id }));
  turn.feed(tool("late", "tool_start"));
  assert.equal(turn.current(now), null);
});

test("an answered approval stops the wait", () => {
  const asked = event({ _type: "tool_approval_required", request_id: "r" });
  assert.equal(after(asked)?.tone, "attention");
  assert.equal(after(asked, event({ _type: "approval_resolved", request_id: "r" }))?.tone, "busy");
});
