import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AssistantFooter } from "../AssistantFooter";
import type { Message } from "../messageTypes";
import type { SessionDetails } from "./sessionDetailsApi";

/** Real footer + viewer; synthetic GET responses only. Never reset a live bot. */
export function mountResetFooterFixture(mode: "restored" | "empty" | "legacy" | "error" | "ordinary" = "restored") {
  const nativeFetch = window.fetch.bind(window);
  const requests: string[] = [];
  const data: SessionDetails = {
    session: { id: "reset-footer-session", bot_id: "snark", user_id: "operator", status: "active", started_at: "2026-10-17T17:27:00Z", ended_at: null, archived_at: null, session_metadata: { title: "Reset footer fixture" } },
    continuity: mode === "legacy" ? null : {
      version: 1, status: mode === "empty" ? "empty" : "restored", captured_at: 1792258020,
      settings: { history_scope: "inline" }, source_message_ids: mode === "empty" ? [] : ["source"],
      shortened_indices: [], summary_count: 0, message_count: mode === "empty" ? 0 : 1, approx_tokens: 20,
      oldest_timestamp: null, newest_timestamp: null,
    },
    messages: mode === "empty" || mode === "legacy" ? [] : [{ index: 0, id: "source", available: true, shortened: false, role: "user", content: "Keep this context readable." }],
    total_count: mode === "empty" || mode === "legacy" ? 0 : 1, offset: 0, has_more: false,
  };
  window.fetch = (input, init) => {
    const url = String(input);
    if (url.startsWith("/api/chat/sessions/by-message/reset-footer-receipt/details") || url.startsWith("/api/chat/sessions/reset-footer-session/details")) {
      requests.push(url);
      return Promise.resolve(new Response(JSON.stringify(data), { status: mode === "error" ? 503 : 200, headers: { "Content-Type": "application/json" } }));
    }
    return nativeFetch(input, init);
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["bots"], [{ slug: "snark", name: "Snark", avatar: "🐺", color: "purple" }]);
  const host = document.createElement("section");
  host.dataset.resetFooterFixture = "";
  host.className = "fixed inset-0 z-[90] overflow-auto bg-slate-950 p-4 text-white";
  document.body.append(host);
  const root = createRoot(host);
  const message: Message = {
    id: "reset-footer-receipt", role: "assistant", timestamp: "2026-10-17T17:27:00Z",
    content: mode === "empty" ? "Session reset. Ready for a new conversation." : mode === "ordinary" ? "An ordinary assistant reply." : "Session reset. Seeded 0 summary records + 66 recent messages (~11.7k tokens). Continuity restored.",
  };
  flushSync(() => root.render(
    <MemoryRouter><QueryClientProvider client={client}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        <div className="rounded-2xl bg-purple-900 px-4 py-3 text-reading">{message.content}</div>
        <AssistantFooter message={message} selectedBot="snark" streamState={{ isStreaming: false, startedAt: null }} onDelete={() => {}} turnDurationMs={1200} />
      </div>
    </QueryClientProvider></MemoryRouter>,
  ));
  return {
    requests,
    isSettled: () => client.isFetching() === 0,
    cleanup() { root.unmount(); host.remove(); client.clear(); window.fetch = nativeFetch; },
  };
}
