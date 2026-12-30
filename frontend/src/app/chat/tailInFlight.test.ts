import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "./messageTypes";
import { tailInFlightIndex } from "./tailInFlight";

const user = (id: string): Message => ({ id, role: "user", content: id });
const assistant = (id: string): Message => ({ id, role: "assistant", content: id });

test("keeps Snark's active reply at the tail when Caid sends a later message", () => {
  const messages = [user("operator"), user("caid")];
  assert.equal(tailInFlightIndex(messages, new Set(["operator"]), new Set()), 0);
  assert.equal(tailInFlightIndex(messages, new Set(["operator", "caid"]), new Set()), 1);
});

test("does not resurrect an answered reply or move an idle historical prompt", () => {
  const messages = [user("operator"), assistant("answer"), user("caid")];
  assert.equal(tailInFlightIndex(messages, new Set(["operator"]), new Set(["operator"])), 2);
  assert.equal(tailInFlightIndex([...messages, assistant("latest")], new Set(), new Set(["operator", "caid"])), -1);
});

test("uses the last user during the stream-registration gap", () => {
  assert.equal(tailInFlightIndex([user("operator")], new Set(), new Set()), 0);
  assert.equal(tailInFlightIndex([user("operator"), assistant("reply")], new Set(), new Set(["operator"])), -1);
});

test("a line said to the live call voice waits for no reply", () => {
  assert.equal(tailInFlightIndex([user("lv-1")], new Set(), new Set()), -1);
  assert.equal(tailInFlightIndex([user("operator"), user("lv-1")], new Set(["operator"]), new Set()), 0);
});
