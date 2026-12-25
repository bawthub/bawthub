import assert from "node:assert/strict";
import test from "node:test";
import { handleToolApprovalRequired, handleToolApprovalPersistFailed } from "./unifiedApprovalHandlers";
import { useChatStore } from "./useChatStore";
import { useApprovalModalStore } from "./useApprovalModalStore";

test("TASK-2920: a card a bot approver decides keeps its inline card but skips the bell and popup", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 200 }));
  const autoOpen = t.mock.method(useApprovalModalStore.getState(), "autoOpenApproval", () => {});
  useChatStore.setState({ bots: {}, pendingApprovalsByBot: {} });
  const base = {
    _type: "tool_approval_required" as const, bot_id: "delegated-bot", user_id: "test-user",
    tool_name: "ops_run", turn_id: "delegated-turn", ts: 123, arguments: {}, subject: "x", prompt: "x",
  };
  handleToolApprovalRequired({ ...base, request_id: "delegated-1", delegated: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(useChatStore.getState().pendingApprovalsByBot[base.bot_id]["delegated-1"]);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(autoOpen.mock.callCount(), 0);

  handleToolApprovalRequired({ ...base, request_id: "for-person-1", delegated: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(autoOpen.mock.callCount(), 1);
});

test("both approval notifications diagnose non-OK and transport failures; only success refreshes the bell", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const target = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let refreshes = 0;
  target.addEventListener("notifications:refresh", () => refreshes++);
  t.mock.method(console, "error", () => {});
  const warn = t.mock.method(console, "warn", () => {});
  const fetchMock = t.mock.method(globalThis, "fetch");
  for (const kind of ["required", "persist_failed"] as const) {
    for (const outcome of [200, 503, "offline"] as const) {
      useChatStore.setState({ bots: {}, pendingApprovalsByBot: {} });
      fetchMock.mock.mockImplementation(async () => {
        if (outcome === "offline") throw new Error("offline");
        return new Response(null, { status: outcome });
      });
      const base = {
        bot_id: "cleanup-notification", user_id: "test-user", request_id: `${kind}-${outcome}`,
        tool_name: "Bash", turn_id: "cleanup-turn", ts: 123,
      };
      const beforeRefresh = refreshes;
      const beforeWarn = warn.mock.callCount();
      if (kind === "required") {
        handleToolApprovalRequired({ ...base, _type: "tool_approval_required", arguments: { command: "secret words" }, subject: "secret words", label: "secret words", prompt: "secret words", severity: "low" });
        assert.ok(useChatStore.getState().pendingApprovalsByBot[base.bot_id][base.request_id]);
      } else {
        handleToolApprovalPersistFailed({ ...base, _type: "tool_approval_persist_failed", detail: "secret words" });
      }
      // TASK-4030: the bell row outlives a private conversation, so it never quotes the request.
      const posted = String(fetchMock.mock.calls.at(-1)?.arguments[1]?.body);
      assert.match(posted, new RegExp(base.request_id));
      assert.doesNotMatch(posted, /secret words/);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(refreshes - beforeRefresh, outcome === 200 ? 1 : 0);
      assert.equal(warn.mock.callCount() - beforeWarn, outcome === 200 ? 0 : 1);
    }
  }
});
