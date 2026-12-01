import { strict as assert } from "node:assert";
import { test } from "node:test";
import { APP_RESYNC_EVENT } from "../chat/stream/appResync";
import type { ApprovalHydrationTrigger } from "./crossBotApprovalsSync";
import { installApprovalHydrationTriggers } from "./approvalHydrationTriggers";

function harness(visible = true) {
  const win = new EventTarget();
  const calls: ApprovalHydrationTrigger[] = [];
  const state = { visible };
  const uninstall = installApprovalHydrationTriggers((t) => calls.push(t), {
    win, isVisible: () => state.visible,
  });
  return { win, calls, state, uninstall };
}

const resync = (reason: string) => new CustomEvent(APP_RESYNC_EVENT, { detail: { reason, gapMs: 0 } });

for (const [reason, trigger] of [
  ["connect", "connect"],
  ["reconnect", "connect"],
  ["wake", "visibility"],
  ["online", "online"],
] as const) {
  test(`TASK-1184: app:resync (${reason}) hydrates with trigger "${trigger}"`, () => {
    const h = harness();
    h.win.dispatchEvent(resync(reason));
    assert.deepEqual(h.calls, [trigger]);
    h.uninstall();
  });
}

test("TASK-1672: approvals:refresh (bell open) hydrates with trigger \"open\"", () => {
  const h = harness();
  h.win.dispatchEvent(new Event("approvals:refresh"));
  assert.deepEqual(h.calls, ["open"]);
  h.uninstall();
});

test("TASK-1184: raw wake events no longer hydrate; the stream owns them", () => {
  const h = harness();
  for (const name of ["app:sse-connected", "pageshow", "online", "focus", "visibilitychange"]) h.win.dispatchEvent(new Event(name));
  assert.deepEqual(h.calls, []);
  h.uninstall();
});

test("TASK-1672: hidden tab — no event load", () => {
  const h = harness(false);
  h.win.dispatchEvent(resync("online"));
  h.win.dispatchEvent(new Event("approvals:refresh"));
  assert.deepEqual(h.calls, []);
  h.uninstall();
});

test("TASK-1672: uninstall removes every listener", () => {
  const h = harness();
  h.uninstall();
  h.win.dispatchEvent(resync("wake"));
  h.win.dispatchEvent(new Event("approvals:refresh"));
  assert.deepEqual(h.calls, []);
});
