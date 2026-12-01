// Dev-only browser fixture. No tool calls, history requests, or writes.
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { ToolCardExpansionMemory } from "../ToolCardExpansionMemory";
import { topTaskReceiptFixtures } from "./taskReceiptFixtures";

let dispose: (() => void) | undefined;

export function clearTaskReceiptFixture() { dispose?.(); dispose = undefined; }

export async function showTaskReceiptFixture(expanded: boolean, paneWidth = window.innerWidth) {
  clearTaskReceiptFixture();
  const host = document.createElement("main");
  host.dataset.taskReceiptFixture = "1";
  host.style.cssText = `position:fixed;inset:0 0 0 auto;width:min(${paneWidth}px,100vw);overflow:auto;z-index:2147483647;background:var(--background,#080e1c);color:white;padding:12px;box-sizing:border-box;`;
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  flushSync(() => root.render(
    <QueryClientProvider client={client}><MemoryRouter><ToolCardExpansionMemory>
      <div className="mx-auto min-w-0 max-w-4xl space-y-2">
        <p className="text-caption text-white/70">Tool receipts · scrubbed stored results · {expanded ? "Expanded" : "Collapsed"}</p>
        {topTaskReceiptFixtures.map(({ name, args, result }, index) => (
          <ClaudeToolCallCard key={name} call={{ key: name, name: `mcp__bawthub__${name}`, turnId: "fixture-turn", messageId: "fixture-message", index,
            iteration: 1, createdAt: "2026-01-02T10:00:00Z", status: "completed", arguments: args, result }}
            defaultExpanded={expanded} groupViewLevel={expanded ? "expanded" : "minimal"} />
        ))}
      </div>
    </ToolCardExpansionMemory></MemoryRouter></QueryClientProvider>,
  ));
  dispose = () => { root.unmount(); client.clear(); host.remove(); };
  for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
  return { cards: host.querySelectorAll(".tool-card").length, expanded: host.querySelectorAll('[data-tool-expanded="true"]').length,
    horizontalOverflow: host.scrollWidth > host.clientWidth };
}
