import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import type { TaskConversationContext } from "@/app/tasks/taskContext/api";

const window = new Window({ url: "http://localhost/tasks/TASK-1929" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const context: TaskConversationContext = {
  task: { shortId: "TASK-1929" }, continuationSessionId: "s1", partial: false, failures: [],
  sessions: [
    { botId: "nova", sessionId: "s1", isPrimary: true, linkedAt: "2026-11-01T00:00:00Z", lastUsedAt: "2026-11-01T00:00:00Z", turns: [] },
    { botId: "snark", sessionId: "s2", isPrimary: false, linkedAt: "2026-11-01T00:00:00Z", lastUsedAt: "2026-11-01T00:00:00Z", turns: [] },
  ],
};
// Mutation fixtures with TanStack's error/mutate/reset contract: mutate clears
// this mutation's previous error, then records a failure or success.
const outcome = { promote: "fail", unlink: "fail" };
function mutation(kind: "promote" | "unlink") {
  return () => {
    const [error, setError] = useState<Error | null>(null);
    return {
      isPending: false, variables: undefined, error,
      mutate: () => setError(outcome[kind] === "fail" ? new Error(`${kind} refused`) : null),
      reset: () => setError(null),
    };
  };
}
mock.module("@/app/tasks/taskContext/useTaskConversationContext", { namedExports: {
  useTaskConversationContext: () => ({ data: context, isPending: false, error: null, isRefetching: false }),
  useSetTaskPrimarySession: mutation("promote"),
  useUnlinkTaskConversationSession: mutation("unlink"),
} });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [{ slug: "nova", name: "Nova" }, { slug: "snark", name: "Snark" }] }) } });
mock.module("@/lib/bots/useBotColors", { namedExports: { useBotColors: () => ({}) } });
mock.module("@/lib/bots/BotAvatar", { namedExports: { BotAvatar: () => null } });
mock.module("@/app/tasks/link/LinkToTaskModal", { defaultExport: () => null });
mock.module("@/lib/ui/confirmAction", { namedExports: { confirmAction: async () => true } });
let TaskConversationSection: typeof import("./TaskConversationSection").default;
before(async () => { ({ default: TaskConversationSection } = await import("./TaskConversationSection")); });

for (const unlinkResult of ["succeeds", "fails"] as const) {
  test(`a failed promote then an unlink that ${unlinkResult} shows only the unlink outcome`, async () => {
    outcome.promote = "fail"; outcome.unlink = unlinkResult === "fails" ? "fail" : "ok";
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    const alert = () => host.querySelector('[role="alert"]')?.textContent ?? null;
    try {
      await act(async () => root.render(<MemoryRouter><TaskConversationSection taskRef="TASK-1929" /></MemoryRouter>));
      const promote = host.querySelector<HTMLButtonElement>('button[title="Promote to primary conversation"]');
      assert.ok(promote); await act(async () => promote.click());
      assert.match(alert() ?? "", /Couldn't make that conversation primary: promote refused/);
      const unlink = host.querySelector<HTMLButtonElement>('button[aria-label="Unlink conversation"]');
      assert.ok(unlink); await act(async () => unlink.click());
      if (unlinkResult === "fails") assert.match(alert() ?? "", /Couldn't unlink that conversation: unlink refused/);
      else assert.equal(alert(), null, "A stale promote failure must not outlive a successful unlink");
    } finally { await act(async () => root.unmount()); host.remove(); }
  });
}
