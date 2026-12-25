import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { ADMISSION_LIMITS, __resetUnifiedEventAdmissionForTests, admitUnifiedEvent, isUnifiedEvent, reportFailedEvent, turnWasShed } from "./unifiedEventAdmission";

const never = () => false;
const base = { bot_id: "snark", turn_id: "turn-delivery-ec62", user_id: "operator" };
const toolStart = (id: string, ts: number) => ({ ...base, _type: "tool_event", event: "tool_start", tool_use_id: id, call_id: `c-${id}`, tool_name: "Read", ts });
const toolEnd = (id: string, ts: number) => ({ ...toolStart(id, ts), event: "tool_end", result: "x".repeat(64) });
const progress = (tools: number, ts: number) => ({ ...base, _type: "subagent_progress", task_id: "a1", tool_use_id: "toolu_agent", last_tool_name: "Grep", usage: { tool_uses: tools }, ts });

beforeEach(() => __resetUnifiedEventAdmissionForTests());

test("a replayed run stream (fresh ts, same identities) is admitted exactly once", () => {
  const run = (tsBase: number) => [
    toolStart("t1", tsBase), toolEnd("t1", tsBase + 1),
    progress(1, tsBase + 2), progress(2, tsBase + 3),
    { ...base, _type: "subagent_started", task_id: "a1", tool_use_id: "toolu_agent", ts: tsBase },
  ];
  const first = run(100).filter((e) => admitUnifiedEvent(e, never, 1_000));
  assert.equal(first.length, 5);
  for (let retry = 1; retry <= 5; retry++) {
    const again = run(100 + retry * 50).filter((e) => admitUnifiedEvent(e, never, 1_000 + retry));
    assert.equal(again.length, 0, `retry ${retry} must be fully deduped`);
  }
});

test("distinct legitimate events are not deduped", () => {
  assert.ok(admitUnifiedEvent(toolStart("t1", 1), never, 0));
  assert.ok(admitUnifiedEvent(toolStart("t2", 1), never, 0));
  assert.ok(admitUnifiedEvent(toolEnd("t1", 2), never, 0));
  assert.ok(admitUnifiedEvent(progress(1, 3), never, 0));
  assert.ok(admitUnifiedEvent(progress(2, 4), never, 0));
  // Same id on another turn is a different call.
  assert.ok(admitUnifiedEvent({ ...toolStart("t1", 1), turn_id: "other" }, never, 0));
  // Deltas without an offset carry no identity and are never deduped.
  const nl = { ...base, _type: "text_delta", delta: "\n" };
  assert.ok(admitUnifiedEvent(nl, never, 0));
  assert.ok(admitUnifiedEvent(nl, never, 0));
});

test("the real tool_start that fills a pending row is not deduped against it", () => {
  assert.ok(admitUnifiedEvent({ ...toolStart("t1", 1), pending: true, arguments: {} }, never, 0));
  assert.ok(admitUnifiedEvent({ ...toolStart("t1", 2), arguments: { file_path: "/a" } }, never, 0));
  assert.equal(admitUnifiedEvent({ ...toolStart("t1", 3), pending: true }, never, 0), false);
  assert.equal(admitUnifiedEvent(toolStart("t1", 4), never, 0), false);
});

test("each partial-args draft of a pending row is admitted once", () => {
  // TASK-3670: drafts share the row's id; their draft number tells them apart.
  const draft = (seq: number, ts: number) => ({ ...toolStart("t1", ts), pending: true, args_seq: seq });
  assert.ok(admitUnifiedEvent(draft(0, 1), never, 0));
  assert.ok(admitUnifiedEvent(draft(1, 2), never, 0));
  assert.ok(admitUnifiedEvent(draft(2, 3), never, 0));
  assert.equal(admitUnifiedEvent(draft(1, 4), never, 0), false);
});

test("terminal turns drop live projections but keep late durable tool_end", () => {
  const done = () => true;
  assert.equal(admitUnifiedEvent(progress(1, 1), done, 0), false);
  assert.equal(admitUnifiedEvent({ ...base, _type: "text_delta", delta: "x", text_offset: 0 }, done, 0), false);
  assert.equal(admitUnifiedEvent(toolEnd("late", 1), done, 0), true);
});

test("a flood of unique events is shed past the per-turn budget and recovers next window", () => {
  const warn = console.warn;
  const warnings: unknown[][] = [];
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    let admitted = 0;
    for (let i = 0; i < 5_000; i++) if (admitUnifiedEvent(toolStart(`f${i}`, i), never, 10)) admitted++;
    assert.equal(admitted, ADMISSION_LIMITS.perTurnEvents);
    // Lifecycle events are never shed, even mid-flood.
    assert.ok(admitUnifiedEvent({ ...base, _type: "turn_complete", status: "error" }, never, 10));
    // Another turn has its own budget.
    assert.ok(admitUnifiedEvent({ ...toolStart("o1", 1), turn_id: "other" }, never, 10));
    // Next window: budget restored, and the shed summary is reported once.
    assert.ok(admitUnifiedEvent(toolStart("after", 1), never, 10 + ADMISSION_LIMITS.windowMs));
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = warn;
  }
});

test("global budget bounds floods spread across many turns", () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    let admitted = 0;
    for (let i = 0; i < 10_000; i++) {
      if (admitUnifiedEvent({ ...toolStart(`g${i}`, i), turn_id: `turn-${i}` }, never, 5)) admitted++;
    }
    assert.equal(admitted, ADMISSION_LIMITS.globalEvents);
  } finally {
    console.warn = warn;
  }
});

test("TASK-3691: replayed events always replay exactly", () => {
  assert.equal(admitUnifiedEvent({ ...base, _type: "text_delta", text_offset: 0, delta: "ab", replayed: true }, never, 1_000), true);
});

test("TASK-2029: a replayed backlog over the per-second budget is not shed", () => {
  let admitted = 0;
  for (let i = 0; i < ADMISSION_LIMITS.perTurnDeltas + 200; i++) {
    if (admitUnifiedEvent({ ...base, _type: "text_delta", text_offset: i * 2, delta: "ab", replayed: true }, never, 1_000)) admitted++;
  }
  assert.equal(admitted, ADMISSION_LIMITS.perTurnDeltas + 200);
});

test("the shared envelope is checked once at entry", () => {
  const good = { ...base, _type: "text_delta", ts: 1 };
  for (const event of [good, { _type: "bot_config" }, { ...good, turn_id: null, ts: null }, { ...good, ts: "2026-01-01T00:00:00Z" }]) {
    assert.equal(isUnifiedEvent(event), true);
  }
  for (const event of [null, [], "text", {}, { ...good, _type: 7 }, { ...good, bot_id: 7 }, { ...good, turn_id: {} }, { ...good, ts: NaN }]) {
    assert.equal(isUnifiedEvent(event), false);
  }
});

test("a failed event is logged by type and turn, and its turn reloads at the end", (t) => {
  const log = t.mock.method(console, "error", () => {});
  assert.equal(turnWasShed(base.bot_id, "turn-failed"), false);
  reportFailedEvent({ ...base, _type: "tool_event", turn_id: "turn-failed" }, new Error("boom"));
  assert.equal(turnWasShed(base.bot_id, "turn-failed"), true);
  assert.deepEqual(log.mock.calls[0].arguments[1], { type: "tool_event", turnId: "turn-failed" });
});
