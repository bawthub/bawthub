// TASK-1950: one bounded synthetic fixture, no live tools/history or mutations.
import React, { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import AgentActivityRow from "./AgentActivityRow";
import { GroupedToolCards } from "./GroupedToolCards";
import { PreferencesProvider } from "@/lib/preferences";
import type { ToolActivityCall } from "./activity/agentActivity";

const call = (key: string, name: string, extra: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key, toolUseId: key, turnId: "mobile-spacing-fixture", messageId: "mobile-spacing-fixture",
  createdAt: "2026-11-02T00:00:00Z", index: 1, iteration: 1, name, status: "completed",
  arguments: { file_path: "/fixture/example.ts" }, result: "EXACT fixture response\n  indentation retained", ...extra,
});
const calls = [
  call("skill", "Skill", { arguments: { skill: "fixture" } }),
  call("read-1", "Read"), call("read-2", "Read"),
  call("bash", "Bash", { arguments: { command: "printf 'fixture'", description: "Inspect synthetic fixture" } }),
  call("expanded", "mcp__fixture__inspect", { arguments: { query: "fixture", payload: "EXACT request" } }),
  call("running", "Bash", { status: "pending", result: null,
    arguments: { command: "printf 'fixture line one'\nprintf 'fixture line two'", description: "Running synthetic check" } }),
  call("failed", "mcp__fixture__error", { error: true, result: "Error: synthetic failure; exact evidence retained" }),
];
const legacyCalls = [call("legacy-1", "fixture_one"), call("legacy-2", "fixture_two")];
const frames = async () => { for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame); };

export async function mountToolMobileSpacingFixture(width: number) {
  const host = document.createElement("div");
  host.dataset.mobileSpacingFixture = "1";
  host.style.cssText = `position:fixed;inset:0 auto 0 0;width:${width}px;overflow:auto;z-index:2147483647;background:#0f172a;color:white;padding:8px;box-sizing:border-box`;
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  flushSync(() => root.render(<QueryClientProvider client={client}><MemoryRouter><PreferencesProvider>
    <Suspense fallback={<p data-fixture-loading>Loading fixture…</p>}>
      <section data-fixture-native>
        <GroupedToolCards items={calls} getName={item => item.name} getKey={item => item.key}
          renderCard={item => <ClaudeToolCallCard call={item} defaultExpanded={item.key === "expanded" || item.key === "running"}
            groupViewLevel={item.key === "expanded" || item.key === "running" ? "expanded" : "minimal"} />} />
      </section>
      <section data-fixture-legacy className="mt-3">
        <AgentActivityRow messageId="mobile-spacing-legacy" calls={legacyCalls} pending={false} defaultCollapsed={false} />
      </section>
    </Suspense>
  </PreferencesProvider></MemoryRouter></QueryClientProvider>));
  await frames();
  return {
    ready: () => !host.querySelector("[data-fixture-loading]") && host.querySelectorAll(".tool-card").length === 9,
    async settle() { await frames(); },
    unmount() { flushSync(() => root.unmount()); client.clear(); host.remove(); },
  };
}
