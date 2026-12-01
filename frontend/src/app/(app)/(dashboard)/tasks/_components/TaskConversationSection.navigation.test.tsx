import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { TaskConversationContext } from "@/app/tasks/taskContext/api";

const window = new Window({ url: "http://localhost/tasks/TASK-1929" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
// The existing sibling association is legitimate durable data, not send intent.
const context: TaskConversationContext = {
  task: { shortId: "TASK-1929" }, continuationSessionId: SESSION, partial: false, failures: [],
  sessions: [
    { botId: "nova", sessionId: SESSION, isPrimary: true, linkedAt: "2026-11-01T00:00:00Z", lastUsedAt: "2026-11-01T00:00:00Z", turns: [] },
    { botId: "snark", sessionId: OTHER, isPrimary: false, linkedAt: "2026-11-01T00:00:00Z", lastUsedAt: "2026-11-01T00:00:00Z", turns: [] },
  ],
};
const original = structuredClone(context);
const mutations: unknown[] = [];
mock.module("@/app/tasks/taskContext/useTaskConversationContext", { namedExports: {
  useTaskConversationContext: () => ({ data: context, isPending: false, error: null, isRefetching: false }),
  useSetTaskPrimarySession: () => ({ isPending: false, mutate: (...args: unknown[]) => mutations.push(args) }),
  useUnlinkTaskConversationSession: () => ({ isPending: false, mutate: (...args: unknown[]) => mutations.push(args) }),
} });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [{ slug: "nova", name: "Nova" }, { slug: "snark", name: "Snark" }] }) } });
mock.module("@/app/chat/useBotColors", { namedExports: { useBotColors: () => ({}) } });
mock.module("@/app/chat/BotAvatar", { namedExports: { BotAvatar: () => null } });
mock.module("@/app/tasks/link/LinkToTaskModal", { defaultExport: () => null });
let TaskConversationSection: typeof import("./TaskConversationSection").default;
before(async () => { ({ default: TaskConversationSection } = await import("./TaskConversationSection")); });
let currentUrl = "";
function Location() { const location = useLocation(); useLayoutEffect(() => { currentUrl = location.pathname + location.search; }); return null; }

for (const [label, botId, sessionId] of [["Open conversation", "nova", SESSION], ["Continue here", "snark", OTHER]]) {
  test(`${label} opens plain bot/session URL and leaves all durable associations untouched`, async t => {
    mutations.length = 0;
    t.mock.method(globalThis, "fetch", async () => { throw new Error("Navigation must not make any network request"); });
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    try {
      await act(async () => root.render(<MemoryRouter initialEntries={["/tasks/TASK-1929?task=TASK-77"]}>
        <Location /><Routes><Route path="/tasks/:task" element={<TaskConversationSection taskRef="TASK-1929" />} />
          <Route path="/chat/:bot/:thread" element={<div>Historical conversation</div>} /></Routes>
      </MemoryRouter>));
      const button = [...host.querySelectorAll("button")].find(el => el.textContent?.trim() === label);
      assert.ok(button); await act(async () => button.click());
      assert.equal(currentUrl, `/chat/${botId}/${sessionId}`);
      assert.deepEqual(mutations, []); assert.deepEqual(context, original);
    } finally { await act(async () => root.unmount()); host.remove(); }
  });
}
