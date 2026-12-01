// TASK-1950 addendum: actual generic JSON paths, synthetic data only.
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { PreferencesProvider } from "@/lib/preferences";
import type { ToolActivityCall } from "./activity/agentActivity";

const result = { query: "synthetic fixture", providers: ["fixture-provider"], count: 1,
  results: [{ title: "EXACT_NESTED_LEAF", snippet: "  literal indentation retained" }] };
const base: ToolActivityCall = { key: "inner-spacing", toolUseId: "inner-spacing", name: "fixture_lookup",
  messageId: "inner-spacing", turnId: "inner-spacing", index: 1, iteration: 1,
  createdAt: "2026-11-02T00:00:00Z", status: "completed", result,
  arguments: { query: "synthetic fixture", providers: ["fixture-provider"] } };
const frames = async () => { for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame); };

export async function mountToolInnerSpacingFixture(width: number) {
  const host = document.createElement("div");
  host.dataset.innerSpacingFixture = "1";
  host.style.cssText = `position:fixed;inset:0 auto 0 0;width:${width}px;overflow:auto;z-index:2147483647;background:#0f172a;color:white;padding:8px;box-sizing:border-box`;
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  flushSync(() => root.render(<QueryClientProvider client={client}><MemoryRouter><PreferencesProvider>
    <div className="space-y-3">
      <ClaudeToolCallCard call={base} defaultExpanded groupViewLevel="expanded" />
      <ClaudeToolCallCard call={{ ...base, key: "mcp-json", toolUseId: "mcp-json", name: "mcp__fixture__lookup" }} defaultExpanded groupViewLevel="expanded" />
    </div>
  </PreferencesProvider></MemoryRouter></QueryClientProvider>));
  await frames();
  return {
    ready: () => host.querySelectorAll(".tool-card").length === 2,
    async settle() { await frames(); },
    unmount() { flushSync(() => root.unmount()); client.clear(); host.remove(); },
  };
}
