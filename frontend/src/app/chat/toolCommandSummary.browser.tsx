// Read-only visual fixture: real tool cards, no tool execution or API writes.
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { ToolCardExpansionMemory } from "./ToolCardExpansionMemory";
import type { ToolActivityCall } from "./activity/agentActivity";

const commands = [
  'cd "~/dev/.worktrees/.wt-project-agent-TASK-42/frontend" && pnpm test unit-alpha.ts',
  'cd "~/dev/.worktrees/.wt-project-agent-TASK-42/frontend" && pnpm test unit-beta.ts',
  'cd "/srv/dev/.wt-project-agent-TASK-42/frontend" && pnpm exec tsc --noEmit',
  'cd "/srv/source with spaces/project/frontend" && git diff --check',
  `printf '%s\\n' "${"a long argument ".repeat(12)}" --distinct-ending`,
  "pwd",
];

export function mountCommandSummaryFixture(target: HTMLElement) {
  const host = document.createElement("section");
  host.id = "command-summary-fixture";
  host.style.cssText = "padding:12px;box-sizing:border-box;width:100%;max-width:100%;";
  const existing = Array.from(target.children, child => [child as HTMLElement, (child as HTMLElement).style.display] as const);
  for (const [child] of existing) child.style.display = "none";
  target.prepend(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  const calls: ToolActivityCall[] = commands.map((command, index) => ({
    key: `summary-${index}`, toolUseId: `summary-${index}`, name: "Bash", index, iteration: 1,
    turnId: "summary-fixture", messageId: "summary-fixture", createdAt: "2026-11-01T00:00:00Z",
    status: "completed", arguments: { command }, result: "Read-only synthetic output",
    resultMeta: { totalTokens: 980, previewChars: 26, complete: true, available: true },
  }));
  flushSync(() => root.render(<QueryClientProvider client={client}><MemoryRouter><ToolCardExpansionMemory>
    <div className="space-y-2">
      <p className="text-label text-white/65">Tool activity · 6 calls · all successful</p>
      {calls.map(call => <ClaudeToolCallCard key={call.key} call={call} defaultExpanded={false} groupViewLevel="minimal" />)}
    </div>
  </ToolCardExpansionMemory></MemoryRouter></QueryClientProvider>));
  return {
    cleanup() {
      flushSync(() => root.unmount());
      client.clear();
      host.remove();
      for (const [child, display] of existing) child.style.display = display;
    },
  };
}
