import assert from "node:assert/strict";
import test from "node:test";
import { liveQuotaIndex } from "./liveQuotaIndex";

const turns = [{ role: "user" }, { role: "assistant" }, { role: "user" }, { role: "assistant" }, { role: "user" }] as const;

test("TASK-1501: at the conversation tail the newest assistant reads live quota", () => {
  assert.equal(liveQuotaIndex(turns, false), 3);
});

test("TASK-1501: a historical window with newer history has no live turn", () => {
  assert.equal(liveQuotaIndex(turns, true), -1);
});

test("TASK-1501: no assistant turn means no live quota", () => {
  assert.equal(liveQuotaIndex([{ role: "user" }], false), -1);
});
