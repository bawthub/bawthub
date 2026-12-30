import { mountTest } from "@/lib/testing/mountTest";
import { until } from "@/lib/testing/until";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApprovalRequest } from "@/lib/opsApi";

mock.module("@/lib/bots/useBotIcon", { namedExports: { useBotIcon: () => () => null } });

let PendingPanel: typeof import("./PendingPanel").default;
before(async () => { ({ default: PendingPanel } = await import("./PendingPanel")); });

const request = (id: string, tool_name: string) => ({
  id, tool_name, bot_id: "sample", severity: "high", subject: id, label: "", prompt: "", policy_id: null,
}) as unknown as ApprovalRequest;

for (const isAdmin of [true, false]) {
  test(`${isAdmin ? "an admin can approve every request" : "anyone else can approve all but a provider key change"}`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => Response.json({ isAdmin }));
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const { host } = await mountTest(
      <QueryClientProvider client={client}>
        <PendingPanel requests={[request("key", "mcp__bawthub__provider_key"), request("other", "Bash")]}
          resolvingIds={[]} policies={[]} now={0} onResolve={() => {}} onEditRule={() => {}} />
      </QueryClientProvider>,
    );
    const count = (label: string) => [...host.querySelectorAll("button")].filter((each) => each.textContent!.trim() === label).length;
    await until(() => count("Approve") === (isAdmin ? 2 : 1));
    assert.equal(host.textContent!.includes("Only an admin can change API keys. Ask one to do it."), !isAdmin);
    assert.equal(count("Deny"), 2);
    assert.equal(count("Cancel"), 2);
  });
}
