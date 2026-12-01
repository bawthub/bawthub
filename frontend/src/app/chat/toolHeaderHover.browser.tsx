// Synthetic real-component fixture only: no app bootstrap, live tool, or API.
import React, { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { ToolCardExpansionMemory } from "./ToolCardExpansionMemory";
import { ChildToolCallsContext } from "./toolMeta";
import type { ToolActivityCall } from "./activity/agentActivity";

export function mountToolHeaderHoverFixture(mode: "Agent" | "Workflow") {
  const host = document.createElement("main");
  host.id = "tool-header-hover-fixture";
  host.style.cssText = "padding:12px;color:white;max-width:900px;box-sizing:border-box";
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const wrap = (node: React.ReactNode) => <QueryClientProvider client={client}><MemoryRouter>
    <ToolCardExpansionMemory><Suspense fallback={<p>Loading fixture…</p>}>{node}</Suspense></ToolCardExpansionMemory>
  </MemoryRouter></QueryClientProvider>;
  const call = (id: string, name: string, index: number): ToolActivityCall => ({
    key: id, toolUseId: id, name, index, iteration: 1, turnId: "hover-fixture", messageId: "hover-fixture",
    createdAt: "2026-11-02T00:00:00Z", status: "completed",
    arguments: { description: id, prompt: "Synthetic hover fixture", file_path: "/fixture.ts", command: "fixture" },
    result: "Short synthetic response",
  });
  const parent = call("hover-parent", mode, 0);
  const children = [call("hover-a", "Read", 1), call("hover-b", "Bash", 2)];
  const outside = call("hover-outside", "ToolSearch", 3);
  const root = createRoot(host);
  flushSync(() => root.render(wrap(<ChildToolCallsContext.Provider value={new Map([[parent.toolUseId!, children]])}>
    <div className="space-y-3"><ClaudeToolCallCard call={parent} defaultExpanded groupViewLevel="expanded" />
      <ClaudeToolCallCard call={outside} defaultExpanded={false} /></div>
  </ChildToolCallsContext.Provider>)));
  return { cleanup() {
    flushSync(() => root.unmount());
    client.clear();
    host.remove();
  } };
}
