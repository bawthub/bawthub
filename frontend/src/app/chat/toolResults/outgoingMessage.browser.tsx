// Dev-only render/interaction fixture. No sends, live records or API writes.
import React, { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ClaudeToolCallCard from "../ClaudeToolCallCard";
import { ChatPaneBotContext } from "../chatPaneBot";
import { ToolCardExpansionMemory } from "../ToolCardExpansionMemory";
import type { ToolActivityCall } from "../activity/agentActivity";

let dispose: (() => void) | undefined;
export function clearOutgoingMessageFixture() { dispose?.(); dispose = undefined; }

export async function runOutgoingMessageBrowserTests(width = 375, keepFixture = false) {
  clearOutgoingMessageFixture();
  const results: { name: string; ok: boolean }[] = [];
  const record = (name: string, ok: boolean) => results.push({ name, ok });
  const host = document.createElement("div");
  host.dataset.outgoingFixture = "1";
  host.style.cssText = `position:fixed;inset:0 auto 0 0;width:${width}px;max-width:100vw;overflow:auto;z-index:2147483647;background:#080e1c;color:white;padding:12px;box-sizing:border-box;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  const settle = async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); };
  const receipt = { delivery_id: "preview-only", status: "QUEUED", target_bot_id: "bot-b", reply_mode: "async", success: true };
  const message = "Please review the renderer.\n\nKeep exact outgoing text visible.\nDo not confuse a queued receipt with a reply.";
  const args = { sender_bot_id: "bot-a", target_bot_id: "bot-b", message };
  const base: ToolActivityCall = { key: "outgoing-preview", name: "mcp__example__bots_send_message", turnId: "fixture", messageId: "fixture",
    index: 1, iteration: 1, createdAt: "2026-11-01T10:00:00Z", status: "completed",
    arguments: args, result: receipt };
  const card = (call: ToolActivityCall) => <ClaudeToolCallCard key={call.key} call={call} defaultExpanded={false} groupViewLevel="preview" />;
  const render = async (node: React.ReactNode) => {
    flushSync(() => root.render(<QueryClientProvider client={client}><MemoryRouter><ChatPaneBotContext.Provider value="bot-a">
      <ToolCardExpansionMemory><Suspense fallback={<p>Loading preview…</p>}>{node}</Suspense></ToolCardExpansionMemory>
    </ChatPaneBotContext.Provider></MemoryRouter></QueryClientProvider>));
    await settle();
  };
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  let copied = "";
  try {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied = text; } } });
    await render(card(base));
    record("exact message visible before Request", host.querySelector('[data-outgoing-message-text]')?.textContent === message
      && !host.querySelector<HTMLDetailsElement>("[data-tool-request]")?.open);
    record("receipt is not labeled Response or Reply", !host.querySelector('[data-tool-response]') && !host.textContent?.includes("Reply"));
    record("card fits narrow container", host.scrollWidth <= host.clientWidth);
    const longMessage = `  ${"Exact message line.\n".repeat(80)}END_OF_FULL_MESSAGE  `;
    await render(card({ ...base, key: "long", arguments: { ...args, message: longMessage } }));
    const expand = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("Show full message"))!;
    const body = host.querySelector(".tool-card-body")!;
    record("inline expansion reachable without card or Request expansion", !!expand
      && expand.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom);
    // TASK-3199: the header's one copy carries the complete message in the request.
    record("message section has no copy of its own", !host.querySelector('[data-outgoing-message] button[aria-label^="Copy"]'));
    host.querySelector<HTMLElement>('[data-testid="tool-card-copy"]')!.click();
    await settle();
    record("copy gets complete exact message while preview is shortened", copied.includes(JSON.stringify(longMessage)));
    expand.click();
    await settle();
    record("inline expansion shows exact tail and whitespace", host.querySelector('[data-outgoing-message-text]')?.textContent === longMessage);
    record("Request remains closed after expansion", !host.querySelector<HTMLDetailsElement>("[data-tool-request]")?.open);
    const raw = [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === "Raw")!;
    raw.click();
    await settle();
    record("Raw inspection remains available", !!host.querySelector("[data-tool-raw]"));
    await render(card({ ...base, key: "waited", name: "bots_send_message",
      result: { ...receipt, status: "DELIVERED", reply_mode: "waited", content: "Reviewed. Exact message and receipts are separate." } }));
    record("waited reply separate from outgoing text", host.textContent?.includes("Reply") === true
      && host.querySelector('[data-outgoing-message-text]')?.textContent === message);
    await render(<div className="space-y-4">
      <h2 className="text-tool text-white/65">Browser-only tool-card previews — no messages sent</h2>
      {card(base)}
      {card({ ...base, key: "waited-final", name: "bots_send_message", result: { ...receipt, status: "DELIVERED", reply_mode: "waited", content: "Reviewed. Keep the request text separate from this recipient reply." } })}
      {card({ ...base, key: "long-final", arguments: { ...args, message: longMessage } })}
    </div>);
    record("final preview fits container", host.scrollWidth <= host.clientWidth);
  } finally {
    if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
    else Reflect.deleteProperty(navigator, "clipboard");
    const cleanup = () => { flushSync(() => root.unmount()); client.clear(); host.remove(); };
    if (keepFixture) dispose = cleanup; else cleanup();
  }
  return { width, passed: results.filter(r => r.ok).length, total: results.length, results };
}
