// Dev-only acceptance: real card components, synthetic calls, no tool dispatch.
import React, { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { ToolCardExpansionMemory } from "../ToolCardExpansionMemory";
import { READABLE_REQUEST_EXAMPLES } from "./readableRequestFixtures";

let cleanup: (() => void) | undefined;
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame); };

export function clearReadableRequestFixture() {
  cleanup?.();
  cleanup = undefined;
}

export async function showReadableRequestFixture() {
  clearReadableRequestFixture();
  const host = document.createElement("main");
  host.id = "readable-request-fixture";
  host.style.cssText = "position:absolute;inset:0 0 auto;z-index:2147483647;background:#080e1c;color:white;padding:12px;box-sizing:border-box;";
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  cleanup = () => { flushSync(() => root.unmount()); client.clear(); host.remove(); };
  const render = (expanded: boolean) => flushSync(() => root.render(
    <QueryClientProvider client={client}><MemoryRouter><ToolCardExpansionMemory>
      <Suspense fallback={<p>Loading synthetic cards…</p>}>
        <div key={String(expanded)} className="mx-auto grid max-w-7xl grid-cols-[repeat(auto-fit,minmax(min(100%,25rem),1fr))] items-start gap-3">
          {READABLE_REQUEST_EXAMPLES.map(({ name, call }) => (
            <div key={name} data-fixture-tool={name} className="min-w-0">
              <ClaudeToolCallCard call={call} defaultExpanded={expanded} groupViewLevel={expanded ? "expanded" : "minimal"} />
            </div>
          ))}
        </div>
      </Suspense>
    </ToolCardExpansionMemory></MemoryRouter></QueryClientProvider>,
  ));
  const rows = () => [...host.querySelectorAll<HTMLElement>("[data-fixture-tool]")];
  const header = (row: HTMLElement) => row.querySelector(".tool-card-head")?.textContent;
  render(false);
  await settle();
  const before = rows().map(row => ({ header: header(row), hasBody: !!row.querySelector(".tool-card-body") }));
  render(true);
  await settle();
  const checks = rows().map((row, index) => {
    const { name, label, value } = READABLE_REQUEST_EXAMPLES[index];
    const request = row.querySelector<HTMLElement>("[data-tool-readable-request]");
    const response = row.querySelector("[data-tool-response]");
    const footer = row.querySelector("[data-tool-request]");
    const field = [...(request?.querySelectorAll("dt") ?? [])].find(term => term.textContent === label)?.nextElementSibling;
    const range = document.createRange();
    if (field) range.selectNodeContents(field);
    const bounds = row.getBoundingClientRect();
    const textFits = field && [...range.getClientRects()].every(rect => rect.left >= bounds.left && rect.right <= bounds.right + 1);
    const precedes = (a: Element | null, b: Element | null) => !!(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const ok = before[index]?.header === header(row) && !before[index]?.hasBody && textFits
      && field?.textContent === value && precedes(request, response) && precedes(response, footer);
    return { name, ok: !!ok };
  });
  return { viewport: innerWidth, count: checks.length, expected: READABLE_REQUEST_EXAMPLES.length,
    failures: checks.filter(check => !check.ok), overflow: host.scrollWidth > host.clientWidth };
}
