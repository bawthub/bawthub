import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolActivityCall } from "../activity/agentActivity";
import type { TurnInterrupt } from "../interruptTimeline";
import type { Message } from "../messageTypes";
import { buildTurnModel, type TurnRenderItem } from "../turnModel";

const iso = (at: number) => new Date(at * 1000).toISOString();
const tool = (id: string, at: number | null, textOffset = 0): ToolActivityCall =>
  ({ key: id, toolUseId: id, name: "Bash", textOffset, createdAt: at === null ? "" : iso(at) }) as unknown as ToolActivityCall;
/** A line about the reply; `written` is how much of it there was (Infinity while it is being said). */
const line = (id: string, at: number, written?: number, tells = "prompt"): Message =>
  ({ id: `lv-own-${id}`, role: "assistant", content: id, timestamp: at, tellsMessageId: tells, interruptContentOffset: written });
const user = (id: string, at: number, offset = 0): TurnInterrupt => ({ message: { id, role: "user", content: id, timestamp: String(at) }, offset });

const label = (item: TurnRenderItem): string => {
  if (item.kind === "toolrun") return item.calls.map(({ call }) => call.key).join("+");
  if (item.kind === "narration") return `(${item.lines.map(({ content }) => content).join(" ")})`;
  if (item.kind === "interrupt") return `user:${item.interrupt.message.id}`;
  return item.kind === "text" ? item.text.trim() : item.kind;
};
const turn = (content: string, calls: ToolActivityCall[], narration: Message[], { interrupts = [] as TurnInterrupt[], streaming = false } = {}) =>
  buildTurnModel({ content, calls, streaming, interrupts, narration }).items.map(label);

test("each thing Narrator says sits between the steps before and after it", () => {
  const calls = [tool("board", 12), tool("find", 32), tool("uptime", 42)];
  const said = [line("one sec", 10, 0), line("snark is busy", 20, 0), line("two messages", 35, 0), line("it stayed up", 45, 0)];
  const interrupts = [user("my messages?", 30)];
  assert.deepEqual(turn("", calls, said, { interrupts, streaming: true }),
    ["(one sec)", "board", "(snark is busy)", "user:my messages?", "find", "(two messages)", "uptime", "(it stayed up)"]);
  // The same after a reload, however the lines arrive.
  assert.deepEqual(turn("", calls, said.toReversed(), { interrupts }), turn("", calls, said, { interrupts, streaming: true }));
});

test("a step splits the talk, nothing between two lines joins them", () => {
  const said = [line("a", 10, 0), line("b", 11, 0), line("c", 20, 0)];
  assert.deepEqual(turn("", [tool("t1", 15), tool("t2", 16)], said), ["(a b)", "t1+t2", "(c)"]);
  assert.deepEqual(turn("", [], said), ["(a b c)"], "a reply with no steps");
});

test("text isn't split: a line said as it was written goes under it, one said before it above", () => {
  const text = "The heating goes down at ten, and nothing else is planned.";
  const calls = [tool("t1", 10, 0), tool("t2", 30, text.length)];
  assert.deepEqual(turn(text, calls, [line("before", 15, 4), line("during", 20, 30)]), ["t1", "(before)", text, "(during)", "t2"]);
  assert.deepEqual(turn(text, calls.slice(0, 1), [line("last", 40, text.length)]), ["t1", text, "(last)"]);
});

test("a line stays where it was heard as the reply grows and once it is saved", () => {
  const first = "It is on its way.";
  const both = `${first} The rest of the answer is longer than that.`;
  assert.deepEqual(turn(first, [], [line("live", 20, Infinity)], { streaming: true }), [first, "(live)"]);
  assert.deepEqual(turn(both, [], [line("live", 20, Infinity)], { streaming: true }), [both, "(live)"]);
  // The server had less of the reply when it was said than this page did.
  assert.deepEqual(turn(both, [], [line("live", 20, 0)]), [both, "(live)"]);
  assert.deepEqual(turn(both, [tool("later", 25, both.length)], [line("live", 20, 0)]), [both, "(live)", "later"]);
});

test("an answer to what the user said mid-reply is never above it", () => {
  const written = "Checking the switch now, one moment.";
  const interrupts = [user("not that one", 50, written.length)];
  const answer = line("one sec", 49, 0, "not that one");
  assert.deepEqual(turn(written, [tool("t", 60, written.length)], [answer], { interrupts }), [written, "user:not that one", "(one sec)", "t"]);
  // Its place counts from there: this one came after the text that follows.
  const all = `${written} It was the other switch that lost its link.`;
  assert.deepEqual(turn(all, [], [line("found it", 70, 30, "not that one")], { interrupts }).at(-1), "(found it)");
  assert.deepEqual(turn(all, [], [line("looking", 52, 2, "not that one")], { interrupts })[2], "(looking)");
});

test("an unknown time or place leaves the words under what they may have told", () => {
  assert.deepEqual(turn("", [tool("t1", null), tool("t2", 30)], [line("a", 20, 0)]), ["t1", "(a)", "t2"]);
  // Saved before lines kept their place.
  assert.deepEqual(turn("Done.", [tool("t1", 30, 0)], [line("old", 20)]), ["t1", "Done.", "(old)"]);
});
