// Dev-only synthetic cards. No tool invocation, live records, or API writes.
// await (await import('/src/app/chat/toolResults/requestResponse.browser.tsx')).runRequestResponseBrowserTests(375)
import React, { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { ToolCardExpansionMemory } from "../ToolCardExpansionMemory";
import type { ToolActivityCall } from "../activity/agentActivity";

let disposeFixture: (() => void) | undefined;

export function clearRequestResponseFixture() {
  disposeFixture?.();
  disposeFixture = undefined;
}

export async function runRequestResponseBrowserTests(width = 375, keepFixture = false) {
  clearRequestResponseFixture();
  const results: { name: string; ok: boolean; detail: unknown }[] = [];
  const record = (name: string, ok: boolean, detail: unknown) => results.push({ name, ok, detail });
  const requestIsSplit = (details: Element) => !!details.parentElement?.parentElement
    && getComputedStyle(details.parentElement.parentElement).display === "grid";
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;max-height:100vh;overflow:auto;z-index:2147483647;background:#111;color:white;padding:12px;box-sizing:border-box;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  let root = createRoot(host);
  const settle = async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); };
  const render = async (node: React.ReactNode) => {
    flushSync(() => root.unmount());
    root = createRoot(host);
    flushSync(() => root.render(<QueryClientProvider client={client}><MemoryRouter><ToolCardExpansionMemory>
      <Suspense fallback={<p>Loading fixture…</p>}>{node}</Suspense>
    </ToolCardExpansionMemory></MemoryRouter></QueryClientProvider>));
    await settle();
  };
  const base: ToolActivityCall = { key: "request-fixture", name: "mcp__example__tasks_get_context", turnId: "fixture", messageId: "fixture",
    index: 1, iteration: 1, createdAt: "2026-10-31T00:00:00Z", status: "completed",
    arguments: { request: { task_id: "TASK-42" } }, result: "# TASK-42 — Synthetic task\n\n**Status:** IN_PROGRESS\n\n## Description\nREADABLERESPONSE" };
  const detail = { shortId: "TASK-42", title: "Synthetic task", status: "IN_PROGRESS", description: "READABLERESPONSE", steps: [] };
  try {
    for (const [name, result, extra] of [
      ["mcp__example__tasks_get_context", base.result, {}],
      ["mcp__example__tasks_get", detail, {}],
      ["mcp__example__unknown", "GENERICRESPONSE", {}],
      ["ToolSearch", "TOOLSEARCHRESPONSE", {}],
      ["mcp__example__unknown", null, { status: "pending" }],
      ["mcp__example__unknown", "FAILEDRESPONSE", { error: true }],
      // TASK-1984: Codex records MCP tools bare; same card, same rich body.
      ["tasks_get", detail, {}],
      ["codex_fixture", "CODEXRESPONSE", {}],
    ] as [string, unknown, Partial<ToolActivityCall>][]) {
      const c = { ...base, name, result, ...extra } as ToolActivityCall;
      await render(<ClaudeToolCallCard call={c} defaultExpanded={false} groupViewLevel="preview" />);
      const body = host.querySelector<HTMLElement>(".tool-card-body")!;
      const request = body.querySelector<HTMLDetailsElement>('[data-tool-request="1"]')!;
      const response = body.querySelector<HTMLElement>('[data-tool-response="1"]')!;
      const label = response.querySelector<HTMLElement>('[data-tool-response-label="1"]')!;
      record(`${name} ${extra.status ?? (extra.error ? "failed" : "completed")} Request/Response visible in Med`,
        request.textContent?.includes("TASK-42") === true
        && (requestIsSplit(request) || request.getBoundingClientRect().top < label.getBoundingClientRect().top)
        && label.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom,
        { height: body.getBoundingClientRect().height, labelBottom: label.getBoundingClientRect().bottom, bottom: body.getBoundingClientRect().bottom });
      record(`${name} fits pane`, host.scrollWidth <= host.clientWidth, { scrollWidth: host.scrollWidth, clientWidth: host.clientWidth });
      record(`${name} Request defaults to its actual layout`, request.open === requestIsSplit(request),
        { open: request.open, split: requestIsSplit(request) });
      if (extra.status === "pending") record("pending response honest", response.textContent?.includes("No response yet") === true, response.textContent);
      if (extra.error) record("failed response honest", response.textContent?.includes("Failed") === true, response.textContent);
    }
    const args = { task_id: "TASK-42", content: `${"long ".repeat(3000)}FULLARGTAIL`, token: "[REDACTED]" };
    const stored = '{"answer":  "EXACTRESPONSE"}';
    await render(<ClaudeToolCallCard call={{ ...base, name: "mcp__example__unknown", arguments: args, result: stored }} defaultExpanded={false} groupViewLevel="preview" />);
    const largeRequest = host.querySelector<HTMLDetailsElement>('[data-tool-request="1"]')!;
    record("large args follow split default and stacked serialization stays lazy",
      largeRequest.open === requestIsSplit(largeRequest)
      && !!host.textContent?.includes("FULLARGTAIL") === largeRequest.open, host.textContent?.length);
    if (!largeRequest.open) largeRequest.querySelector<HTMLElement>("summary")!.click();
    await settle();
    record("expanded request disclosure mounts complete tail", host.querySelector('[data-tool-request-full="1"]')?.textContent?.includes("FULLARGTAIL") === true,
      host.querySelector('[data-tool-request-full="1"]')?.textContent?.length);
    const rawButton = [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === "Raw")!;
    rawButton.click();
    await settle();
    const raw = host.querySelector('[data-tool-raw="1"]');
    record("Raw retains exact spacing and pre-redacted arguments", raw?.textContent?.includes(stored) === true && raw.textContent.includes("[REDACTED]"), raw?.textContent?.length);
    await render(<ClaudeToolCallCard call={base} defaultExpanded={false} groupViewLevel="minimal" />);
    record("Min remains header-only", !host.querySelector(".tool-card-body"), host.textContent);
    await render(<ClaudeToolCallCard call={{ ...base, name: "mcp__example__unknown", arguments: args, result: stored }} defaultExpanded groupViewLevel="expanded" />);
    const fullRequest = host.querySelector<HTMLDetailsElement>('[data-tool-request="1"]')!;
    const defaultOpen = requestIsSplit(fullRequest);
    record("Full Request follows actual pane layout with visible response", fullRequest.open === defaultOpen
      && !!host.querySelector('[data-tool-response="1"]'), host.textContent?.length);
    fullRequest.querySelector<HTMLElement>("summary")!.click();
    await settle();
    record("Full Request respects explicit opposite choice", fullRequest.open === !defaultOpen
      && !!host.querySelector('[data-tool-request-full="1"]') === !defaultOpen, host.textContent?.length);
    // Final synthetic desktop/mobile view also checks native and shell paths.
    await render(<div className="space-y-3">
      <h2>Request follows split / stacked layout — Full cards</h2>
      {(["Read", "Bash", "mcp__example__unknown"] as const).map((name, index) => <ClaudeToolCallCard key={name}
        call={{ ...base, key: name, name, index, arguments: { ...args, file_path: "/fixture.ts", command: "printf 'fixture output'" }, result: "Fixture response stays visible" }}
        defaultExpanded groupViewLevel="expanded" />)}
    </div>);
    record("fresh Full native/MCP disclosures match their actual pane layout", host.querySelectorAll('[data-tool-request="1"]').length === 3
      && [...host.querySelectorAll<HTMLDetailsElement>('[data-tool-request="1"]')].every(details => details.open === requestIsSplit(details)), host.textContent?.length);
    record("fresh Full cards fit pane", host.scrollWidth <= host.clientWidth, { scrollWidth: host.scrollWidth, clientWidth: host.clientWidth });
  } finally {
    const cleanup = () => { flushSync(() => root.unmount()); client.clear(); host.remove(); };
    if (keepFixture) disposeFixture = cleanup;
    else cleanup();
  }
  return { width, passed: results.filter(result => result.ok).length, total: results.length, results };
}
