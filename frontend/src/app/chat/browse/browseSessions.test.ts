import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolActivityCall } from "../activity/agentActivity";
import { buildTurnModel } from "../turnModel";
import { createBrowseReader, gatherBrowseSessions, placeBrowseCalls } from "./browseSessions";
import { saidOf } from "./browseWords";

let made = 0;
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute)).toISOString();
const wrapped = (data: object) => [{ type: "text", text: JSON.stringify({ untrusted_content: true, data: JSON.stringify(data) }) }];

function call(args: object, result: object | null, more: Partial<ToolActivityCall> = {}): ToolActivityCall {
  made += 1;
  return {
    key: `c${made}`, toolUseId: `c${made}`, turnId: "t1", messageId: "m1", createdAt: at(made), index: made, iteration: 1, textOffset: 0,
    name: "mcp__bawthub__web_browse", arguments: args, status: result ? "completed" : "pending",
    ...(result ? { result: wrapped(result) } : {}), ...more,
  } as ToolActivityCall;
}
const open = (title = "Shop", more = {}) => call({ action: "open", url: "https://www.shop.example/a" }, { title }, more);
const read = (more = {}) => call({ action: "read" }, { title: "Shop" }, more);
const failed = (args: object, error: string, more = {}) => call(args, { error }, { error: true, ...more });
const turn = (calls: ToolActivityCall[], running = false) => ({ calls, running });
const items = (content: string, calls: ToolActivityCall[]) => buildTurnModel({ content, calls, streaming: false, botId: "bot", interrupts: [] }).items;

test("a session keeps its steps over replies and new sites", () => {
  const sessions = gatherBrowseSessions([turn([open(), read()]), turn([open("Other"), read({ turnId: "t2" })], true)]);
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0].steps.map((step) => step.number), [1, 2, 3, 4]);
  assert.equal(sessions[0].state, "live");
});

test("closing the browser, a lost browser, a long gap and the user's own browser each start another card", () => {
  const start = open();
  const later = (minutes: number) => new Date(Date.parse(start.createdAt) + minutes * 60_000).toISOString();
  const count = (...calls: ToolActivityCall[]) => gatherBrowseSessions([turn(calls)]).length;
  assert.equal(count(open(), call({ action: "done" }, { note: "Closed." }), open()), 2);
  assert.equal(count(open(), failed({ action: "read" }, "No page is open. Open one first."), open()), 2);
  assert.equal(count(start, open("Shop", { createdAt: later(4) })), 1);
  assert.equal(count(start, open("Shop", { createdAt: later(6) })), 2);
  assert.equal(count(open(), call({ action: "open", url: "https://a.example", signed_in: true }, { title: "A" })), 2);
});

test("a page waiting for the user stays in its session when the bot is refused another", () => {
  const handoff = () => call({ action: "handoff", text: "sign in" }, { title: "Check" });
  const refused = "The user has the page until its check is over.";
  const other = { action: "open", url: "https://a.example", signed_in: true };
  for (const next of [
    () => [failed(other, refused)],
    () => [call(other, null)],
    () => [failed({ action: "read" }, refused), failed({ action: "open", url: "https://a.example" }, refused, { createdAt: at(made + 90) })],
    () => [failed({ action: "read" }, refused), call({ action: "open", url: "https://a.example" }, null, { createdAt: at(made + 90) })],
  ]) {
    const sessions = gatherBrowseSessions([turn([open(), handoff(), ...next()], true)]);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].handoff?.action, "handoff");
  }
  // Once the user is done, their own browser is another one, refused before or not.
  assert.equal(gatherBrowseSessions([turn([open(), handoff(), failed(other, refused), call(other, { title: "A" })])]).length, 2);
});

test("a session is live, idle while the bot does something else, and over with its reply", () => {
  const calls = [open(), read()];
  const other = { ...read(), name: "Read" };
  const state = (list: ToolActivityCall[], running: boolean) => gatherBrowseSessions([turn(list, running)])[0].state;
  assert.equal(state(calls, true), "live");
  assert.equal(state([...calls, other], true), "idle");
  assert.equal(state(calls, false), "ended");
});

test("a helper agent's own browsing is left to that agent's card", () => {
  assert.deepEqual(gatherBrowseSessions([turn([read({ parentToolUseId: "agent" })])]), []);
});

test("a reply without a new step gives back the same sessions", () => {
  const reader = createBrowseReader();
  const calls = [open(), read()];
  const first = reader([turn(calls, true)]);
  assert.equal(reader([turn([...calls], true)]), first);
  const next = reader([turn([...calls, read()], true)]);
  assert.notEqual(next, first);
});

test("one card, then a link only where something came between", () => {
  const before = [open(), read(), read()].map((one) => ({ ...one, textOffset: 0 }));
  const after = [read(), read()].map((one) => ({ ...one, textOffset: 11 }));
  const all = [...before, ...after];
  const data = createBrowseReader()([turn(all)]);
  const places = placeBrowseCalls(items("Looking on. Done.", all), data);
  assert.deepEqual(all.map((one) => places.get(one)?.kind), ["card", "hidden", "hidden", "link", "hidden"]);
});

test("a page handed over in a later reply keeps its own card there", () => {
  const first = open();
  const handoff = call({ action: "handoff", text: "sign in" }, { title: "Check" }, { turnId: "t2" });
  const data = createBrowseReader()([turn([first]), turn([handoff])]);
  assert.equal(placeBrowseCalls(items("", [handoff]), data).get(handoff)?.kind, "own");
});

test("captions say what each step did", () => {
  const said = (calls: ToolActivityCall[]) => {
    const { steps } = gatherBrowseSessions([turn(calls, true)])[0];
    return saidOf(steps[steps.length - 1], steps[steps.length - 2]);
  };
  assert.equal(said([call({ action: "open", url: "https://www.shop.example/a" }, null)]), "Opening shop.example/a…");
  assert.equal(said([open()]), "Opened Shop.");
  assert.equal(said([open(), call({ action: "click", target: "Plans" }, { title: "Plans page" })]), "Clicked “Plans”. Plans page opened.");
  assert.equal(said([open(), call({ action: "click", target: "Plans" }, { title: "Shop" })]), "Clicked “Plans”.");
  assert.equal(said([open(), failed({ action: "click", target: "Plans" }, "The page doesn't show 'Plans' as text.")]), "Couldn’t find “Plans”.");
  assert.equal(said([open(), failed({ action: "read" }, "No page is open.")]), "The browser had already closed.");
  assert.equal(said([open(), call({ action: "scroll", amount: -2 }, { title: "Shop" })]), "Scrolled up.");
});
