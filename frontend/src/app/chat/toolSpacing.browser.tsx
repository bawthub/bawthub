// Synthetic geometry fixture only. No API/model invocation or stored history.
import React, { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import type { ToolActivityCall } from "./activity/agentActivity";

let dispose: (() => void) | undefined;
export function clearToolSpacingFixture() { dispose?.(); dispose = undefined; }

export async function toolSpacingFixture(width = 1000, density: "preview" | "expanded" = "expanded") {
  clearToolSpacingFixture();
  const host = document.createElement("div");
  host.dataset.spacingFixture = "1";
  host.style.cssText = `position:fixed;inset:0 auto 0 0;width:${width}px;overflow:auto;z-index:2147483647;background:#111827;color:white;padding:8px;box-sizing:border-box`;
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const calls: ToolActivityCall[] = [
    ["Edit", { file_path: "/fixture/example.ts", old_string: "const before = 1;", new_string: "const after = 2;" }, "Updated fixture file successfully"],
    ["Read", { file_path: "/fixture/example.ts", offset: 1, limit: 8 }, "1\tconst first = 1;\n2\tconst second = 2;\n3\tconst third = 3;\n4\tconst fourth = 4;\n5\tconst fifth = 5;\n6\tconst sixth = 6;\n7\tconst seventh = 7;\n8\tconst eighth = 8;"],
    ["Bash", { command: "printf 'line one'\nprintf 'line two'\nprintf 'line three'", description: "Fixture command" }, "line one\nline two\nline three\nline four\nline five\nline six"],
    ["mcp__fixture__inspect", { query: "fixture", limit: 8 }, "Result one\nResult two\nResult three\nResult four\nResult five\nResult six\nResult seven\nResult eight"],
  ].map(([name, args, result], index) => ({ key: String(name), name: String(name), arguments: args, result,
    status: "completed", index, iteration: 1, turnId: "fixture", messageId: "fixture", createdAt: "" }));
  flushSync(() => root.render(<QueryClientProvider client={client}><MemoryRouter><Suspense fallback={<p>Loading fixture…</p>}>
    <div className="space-y-2">{calls.map(call => <ClaudeToolCallCard key={call.key} call={call} defaultExpanded={density === "expanded"} groupViewLevel={density} />)}</div>
  </Suspense></MemoryRouter></QueryClientProvider>));
  // Includes the lazy diff module and ResizeObserver split-layout pass.
  await new Promise(resolve => setTimeout(resolve, 500));
  await new Promise(requestAnimationFrame);
  dispose = () => { flushSync(() => root.unmount()); client.clear(); host.remove(); };
  return { width, density, cards: [...host.querySelectorAll<HTMLElement>(".tool-card")].map((card, index) => {
    const body = card.querySelector<HTMLElement>(".tool-card-body");
    const response = card.querySelector<HTMLElement>('[data-tool-response="1"]');
    const responseLabel = response?.querySelector<HTMLElement>('[data-tool-response-label="1"]');
    const output = response?.querySelector<HTMLElement>("pre");
    const summary = card.querySelector<HTMLElement>('[data-tool-request="1"] summary');
    const bodyBottom = body?.getBoundingClientRect().bottom ?? 0;
    const content = output ?? response;
    const visibleOutput = content ? Math.max(0, Math.min(content.getBoundingClientRect().bottom, bodyBottom) - content.getBoundingClientRect().top) : 0;
    return { name: calls[index].name, height: card.getBoundingClientRect().height, bodyHeight: body?.getBoundingClientRect().height,
      requestHeight: summary?.getBoundingClientRect().height, responseLabelHeight: responseLabel?.getBoundingClientRect().height,
      visibleOutputHeight: visibleOutput, outputHeight: output?.getBoundingClientRect().height,
      fontSize: output ? getComputedStyle(output).fontSize : null,
      requestClosed: !card.querySelector<HTMLDetailsElement>('[data-tool-request="1"]')?.open,
      responseVisible: !!responseLabel && responseLabel.getBoundingClientRect().bottom <= bodyBottom,
      rawAvailable: [...card.querySelectorAll("button")].some(button => button.textContent === "Raw"),
      horizontalOverflow: card.scrollWidth > card.clientWidth + 1 };
  }), overflow: host.scrollWidth > host.clientWidth + 1 };
}
