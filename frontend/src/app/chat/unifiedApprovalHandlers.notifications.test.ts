import assert from "node:assert/strict";
import test from "node:test";
import { handleToolApprovalRequired, handleToolApprovalPersistFailed } from "./unifiedApprovalHandlers";
import { useChatStore } from "./useChatStore";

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
        handleToolApprovalRequired({ ...base, _type: "tool_approval_required", arguments: {}, subject: "test", prompt: "test", severity: "low" });
        assert.ok(useChatStore.getState().pendingApprovalsByBot[base.bot_id][base.request_id]);
      } else {
        handleToolApprovalPersistFailed({ ...base, _type: "tool_approval_persist_failed", detail: "fixture failure" });
      }
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(refreshes - beforeRefresh, outcome === 200 ? 1 : 0);
      assert.equal(warn.mock.callCount() - beforeWarn, outcome === 200 ? 0 : 1);
    }
  }
});
