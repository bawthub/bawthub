import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionDetailsDialog } from "./SessionDetailsDialog";
import type { SessionDetails } from "./sessionDetailsApi";

/** Isolated visual fixture: no writes, rotations, messages, or live session API. */
export function mountSessionDetailsFixture(mode: "restored" | "legacy" | "prepared" | "failed" | "empty" = "restored", paginated = false) {
  const nativeFetch = window.fetch.bind(window);
  const fixture: SessionDetails = {
    session: {
      id: "session-viewer-fixture", bot_id: "caid", user_id: "operator", status: "active",
      started_at: "2026-10-17T01:26:00-04:00", ended_at: null, archived_at: null,
      session_metadata: { title: "Continuity and session navigation", agent_session_key_models: { claude_code: "example-model" }, reset_predecessor_ids: ["previous-session"] },
    },
    continuity: mode === "legacy" ? null : {
      version: 1, status: mode, captured_at: 1792214760,
      settings: { history_scope: "inline+summaries", seed_message_max_chars: 3000 },
      source_message_ids: ["summary-1", "reset-1", "receipt-1", "user-1", "reply-1", "missing-1"], shortened_indices: [4],
      summary_count: 1, message_count: 5, approx_tokens: 1100,
      oldest_timestamp: 1792124760, newest_timestamp: 1792214760,
    },
    messages: mode === "legacy" ? [] : [
      { index: 0, id: "summary-1", available: true, shortened: false, role: "summary", timestamp: 1792124760, content: "The session viewer should reference existing messages. No duplicated history, and no extra link table." },
      { index: 1, id: "reset-1", available: true, shortened: false, role: "user", timestamp: 1792214600, content: "/new" },
      { index: 2, id: "receipt-1", available: true, shortened: false, role: "assistant", timestamp: 1792214600, content: "Session reset. Seeded 4 recent messages." },
      { index: 3, id: "user-1", available: true, shortened: false, role: "user", timestamp: 1792214700, content: "Show me what continuity brought into this conversation." },
      { index: 4, id: "reply-1", available: true, shortened: true, role: "assistant", timestamp: 1792214760, content: "We kept the **session as the single source of truth**, with references to the messages selected when it began.\n\nThe viewer lets you read that context without starting a new conversation or changing the current session. Short messages are visible immediately; longer replies can be expanded when you want the detail.\n\n" + "The underlying messages stay where they belong. Missing sources are marked unavailable, and the original selection order is preserved. ".repeat(7) + "\n\nEnd of the full source message." },
      { index: 5, id: "missing-1", available: false, shortened: false },
    ], total_count: mode === "legacy" ? 0 : 6, offset: 0, has_more: false,
  };
  if (mode === "empty" && fixture.continuity) {
    fixture.messages = [];
    fixture.total_count = 0;
    Object.assign(fixture.continuity, { source_message_ids: [], shortened_indices: [], message_count: 0, summary_count: 0, approx_tokens: 0 });
  }
  if (paginated && fixture.continuity) {
    fixture.messages = Array.from({ length: 51 }, (_, index) => ({ index, id: `page-${index}`, available: true, shortened: false, role: "user", content: `Paginated source ${index + 1}`, timestamp: 1792214760 }));
    fixture.total_count = 51;
    Object.assign(fixture.continuity, { source_message_ids: fixture.messages.map(message => message.id), shortened_indices: [], summary_count: 0, message_count: 51 });
  }
  let failing = false;
  window.fetch = (input, init) => {
    if (String(input).startsWith("/api/chat/sessions/session-viewer-fixture/details")) {
      if (failing) return Promise.resolve(new Response("{}", { status: 503 }));
      const offset = Number(new URL(String(input), location.origin).searchParams.get("offset") ?? 0);
      const response = { ...fixture, messages: fixture.messages.slice(offset, offset + 50), offset, has_more: offset + 50 < fixture.total_count };
      return Promise.resolve(new Response(JSON.stringify(response), { headers: { "Content-Type": "application/json" } }));
    }
    return nativeFetch(input, init);
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["bots"], [{ slug: "caid", name: "Caid", avatar: "🧲", color: "cyan" }]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let closed: string | undefined;
  flushSync(() => root.render(
    <MemoryRouter><QueryClientProvider client={client}>
      <SessionDetailsDialog sessionId="session-viewer-fixture" botId="caid" userId="operator" open onClose={(reason) => { closed = reason ?? "dismiss"; flushSync(() => root.render(null)); }} />
    </QueryClientProvider></MemoryRouter>,
  ));
  return {
    get closed() { return closed; },
    setFailure(value: boolean) { failing = value; },
    cleanup() { root.unmount(); host.remove(); client.clear(); window.fetch = nativeFetch; },
  };
}
