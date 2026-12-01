import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveLiveActivity,
  sweepLiveActivityHold,
} from "./useLiveActivityHold";
import type { ToolActivityCall } from "./agentActivity";

function call(callId: string): ToolActivityCall {
  return {
    key: callId,
    turnId: "turn-1",
    messageId: "server-1",
    createdAt: "2026-06-20T00:00:00.000Z",
    index: 0,
    iteration: 0,
    name: "Bash",
    arguments: {},
    result: null,
    status: "pending",
    callId,
  };
}

// turnId → userMsgId, mirroring the store's pending-turns map.
const pending = (userMsgId: string) => new Map([["turn-1", userMsgId]]);

test("non-active rows pass through unchanged (no hold)", () => {
  const hold = new Map<string, ToolActivityCall[]>();
  const calls = [call("a")];
  const out = resolveLiveActivity(hold, pending("local-user-1"), "local-user-1", false, calls);
  assert.equal(out, calls);
  assert.equal(hold.size, 0);
});

test("active rows without a resolvable turn-id pass through (non-agent)", () => {
  const hold = new Map<string, ToolActivityCall[]>();
  const calls = [call("a")];
  // pendingTurns maps turn-1 → someone else, so this row has no turn-id.
  const out = resolveLiveActivity(hold, pending("other"), "local-user-1", true, calls);
  assert.equal(out, calls);
  assert.equal(hold.size, 0);
});

test("active non-empty frame records the calls under the turn-id", () => {
  const hold = new Map<string, ToolActivityCall[]>();
  const calls = [call("a"), call("b")];
  const out = resolveLiveActivity(hold, pending("local-user-1"), "local-user-1", true, calls);
  assert.equal(out, calls);
  assert.deepEqual(hold.get("turn-1"), calls);
});

test("THE FIX: an empty frame is bridged with the SAME held reference", () => {
  const hold = new Map<string, ToolActivityCall[]>();
  const calls = [call("a")];
  // Frame 1: present, keyed under the optimistic id.
  resolveLiveActivity(hold, pending("local-user-1"), "local-user-1", true, calls);
  // Frame 2: the message-array re-keyed to the server id; the activity bucket
  // hasn't caught up, so this row reads empty. pendingTurns flipped with it.
  const bridged = resolveLiveActivity(hold, pending("server-1"), "server-1", true, []);
  // Same reference → AgentActivityRow's memo skips the render entirely.
  assert.equal(bridged, calls, "empty frame must return the prior non-empty array (by reference)");
});

test("a later real bucket overwrites the held value", () => {
  const hold = new Map<string, ToolActivityCall[]>();
  const first = [call("a")];
  const second = [call("a"), call("b")];
  resolveLiveActivity(hold, pending("server-1"), "server-1", true, first);
  resolveLiveActivity(hold, pending("server-1"), "server-1", true, []); // bridged
  const out = resolveLiveActivity(hold, pending("server-1"), "server-1", true, second);
  assert.equal(out, second);
  assert.deepEqual(hold.get("turn-1"), second);
});

test("sweep drops hold keys whose turn has ended", () => {
  const hold = new Map<string, ToolActivityCall[]>([["turn-1", [call("a")]]]);
  // turn-1 still in flight → kept.
  sweepLiveActivityHold(hold, pending("server-1"));
  assert.ok(hold.has("turn-1"));
  // turn-1 gone from pendingTurns → dropped.
  sweepLiveActivityHold(hold, new Map());
  assert.equal(hold.size, 0);
});

test("once the turn is inactive, the real (possibly empty) bucket is used", () => {
  const hold = new Map<string, ToolActivityCall[]>();
  resolveLiveActivity(hold, pending("server-1"), "server-1", true, [call("a")]);
  // Turn completed: isActive=false → pass through verbatim even though a hold exists.
  const out = resolveLiveActivity(hold, pending("server-1"), "server-1", false, []);
  assert.deepEqual(out, []);
});
