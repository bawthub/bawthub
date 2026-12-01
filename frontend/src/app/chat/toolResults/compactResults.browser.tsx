// Dev-only, synthetic render acceptance. Never invokes tools, reads real memory,
// writes bot state, or makes model calls. Remove with clearCompactResultFixture().
import React, { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { ToolCardExpansionMemory } from "../ToolCardExpansionMemory";
import type { ToolActivityCall } from "../activity/agentActivity";
import { COMPACT_BOARD, COMPACT_MEMORY } from "./compactResultFixtures";

type Mode = "minimal" | "preview" | "expanded";
type Variant = "standard" | "long" | "empty" | "sparse" | "paged";
let disposeFixture: (() => void) | undefined;

export function clearCompactResultFixture() {
  disposeFixture?.();
  disposeFixture = undefined;
}

export async function showCompactResultFixture(width = 390, mode: Mode = "preview", variant: Variant = "standard") {
  clearCompactResultFixture();
  const host = document.createElement("main");
  host.dataset.compactResultFixture = "1";
  host.style.cssText = `position:fixed;inset:0 auto 0 0;width:min(${width}px,100vw);overflow:auto;z-index:2147483647;background:var(--background,#080e1c);color:white;padding:12px;box-sizing:border-box;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  // Bot identity is synthetic too; queries stay disabled.
  client.setQueryData(["bots"], [{ slug: "fixture-bot", name: "Fixture", avatar: "☁️", agent_backend: "claude-code" }]);
  const root = createRoot(host);
  const base: ToolActivityCall = {
    key: "compact-board-fixture", name: "mcp__example__tasks_board", turnId: "fixture", messageId: "fixture",
    index: 1, iteration: 1, createdAt: "2026-11-07T12:00:00Z", status: "completed",
    arguments: { limit: 10, rows: "active" }, result: COMPACT_BOARD,
  };
  let board: unknown = COMPACT_BOARD;
  let memory: unknown = COMPACT_MEMORY;
  if (variant === "empty") { board = { lanes: [] }; memory = { version: 0, items: [] }; }
  if (variant === "sparse") {
    board = { lanes: [COMPACT_BOARD.lanes[1]] };
    memory = { items: [{ future_field: true }, { title: "Legacy entry", status: "legacy-state", initiative_task_id: "TASK-9" }, null] };
  }
  if (variant === "long") {
    const long = "unbrokentext".repeat(600);
    board = { lanes: [{ id: "doing", label: "Doing", shown: 1, older: 0, active: true,
      rows: [{ shortId: "TASK-45", title: long, status: "WAITING", waitingOn: "EXTERNAL", waitingReason: long }] }] };
    memory = { items: [{ objective: long, status: long, task_status: long, next_action: long, blockers: [long], checkpoint: long },
      { objective: "Second entry remains reachable", status: "planned" }] };
  }
  if (variant === "paged") {
    board = { lanes: [{ id: "doing", label: "Doing", shown: 125, older: 0, active: true,
      rows: Array.from({ length: 125 }, (_, i) => ({ shortId: `TASK-${i + 1}`, title: `Returned task ${i + 1}`, status: "IN_PROGRESS" })) }] };
    memory = { items: Array.from({ length: 125 }, (_, i) => ({ objective: `Memory entry ${i + 1}`, status: "active" })) };
  }
  flushSync(() => root.render(
    <QueryClientProvider client={client}><MemoryRouter><ToolCardExpansionMemory>
      <Suspense fallback={<p>Loading synthetic cards…</p>}>
        <div className="min-w-0 space-y-3">
          <header className="text-tool text-white/70">Synthetic tool results · {mode === "preview" ? "Medium" : mode === "minimal" ? "Min" : "Max"} · {variant}</header>
          <ClaudeToolCallCard call={{ ...base, result: board }} defaultExpanded={mode === "expanded"} groupViewLevel={mode} />
          <ClaudeToolCallCard call={{ ...base, key: "compact-memory-fixture", name: "mcp__example__working_memory_list",
            arguments: { include_archived: false }, result: memory }} defaultExpanded={mode === "expanded"} groupViewLevel={mode} />
        </div>
      </Suspense>
    </ToolCardExpansionMemory></MemoryRouter></QueryClientProvider>,
  ));
  disposeFixture = () => { flushSync(() => root.unmount()); client.clear(); host.remove(); };
  // Lazy card bodies and ResizeObserver settle without relying on wall clocks.
  for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
  return { width: host.clientWidth, scrollWidth: host.scrollWidth, mode, variant };
}

export async function runCompactResultBrowserTests(width = 390) {
  const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
  const record = (name: string, ok: boolean, detail?: unknown) => checks.push({ name, ok, detail });
  const host = () => document.querySelector<HTMLElement>("[data-compact-result-fixture]")!;
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); };
  const visibleWithinResponse = (element: Element) => {
    const parent = element.closest('[data-tool-response="1"]')!;
    const child = element.getBoundingClientRect();
    const box = parent.getBoundingClientRect();
    return child.top >= box.top && child.bottom <= box.bottom + 1;
  };
  try {
    await showCompactResultFixture(width);
    record("Medium shows task and objective immediately", visibleWithinResponse(host().querySelector("[data-task-row]")!)
      && visibleWithinResponse(host().querySelector("[data-working-memory-entry] p")!));
    record("Medium has compact totals and no false empty lane", !!host().querySelector("[data-board-totals]")
      && !host().textContent?.includes("No tasks."));
    for (const body of host().querySelectorAll(".tool-card-body")) {
      record("response before Request before Raw", !!body.querySelector("[data-tool-response]") &&
        !!(body.querySelector("[data-tool-response]")!.compareDocumentPosition(body.querySelector("[data-tool-request]")!) & Node.DOCUMENT_POSITION_FOLLOWING)
        && !!(body.querySelector("[data-tool-request]")!.compareDocumentPosition([...body.querySelectorAll("button")].find(b => b.textContent?.trim() === "Raw")!) & Node.DOCUMENT_POSITION_FOLLOWING));
    }
    record("Medium no horizontal overflow", host().scrollWidth <= host().clientWidth);
    await showCompactResultFixture(width, "minimal");
    record("Min header only", !host().querySelector(".tool-card-body"));
    await showCompactResultFixture(width, "expanded");
    record("Max retains full lane coverage", host().textContent?.includes("109 in window · 231 older · rows omitted") === true);
    const rawButton = [...host().querySelectorAll("button")].find(b => b.textContent?.trim() === "Raw")!;
    rawButton.click(); await settle();
    record("Raw available with full payload", host().querySelector("[data-tool-raw]")?.textContent?.includes("rowsOmitted") === true);
    for (const variant of ["long", "empty", "sparse"] as const) {
      await showCompactResultFixture(width, "preview", variant);
      record(`${variant} fits pane`, host().scrollWidth <= host().clientWidth);
      record(`${variant} still uses human renderers`, !!host().querySelector("[data-tool-response]") && !host().textContent?.includes("Loading synthetic"));
    }
    await showCompactResultFixture(width, "expanded", "paged");
    record("large payload mounts at most 20 per tool", host().querySelectorAll("[data-task-row]").length === 20
      && host().querySelectorAll("[data-working-memory-entry]").length === 20);
    const next = [...host().querySelectorAll("button")].filter(b => b.textContent === "Next");
    next.forEach(b => b.click()); await settle();
    record("pagination advances without unlimited growth", host().querySelector("[data-task-row]")?.getAttribute("data-task-row") === "TASK-21"
      && host().querySelectorAll("[data-task-row]").length === 20
      && host().querySelector("[data-working-memory-entry]")?.textContent?.includes("Memory entry 21") === true);
  } finally {
    await showCompactResultFixture(width);
  }
  return { width, passed: checks.filter(c => c.ok).length, total: checks.length, checks };
}
