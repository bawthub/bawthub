// Run in dev Vite with Playwright or the browser console:
// await (await import('/src/app/(app)/(dashboard)/tools/turn-logs/contextTrendPanel.browser.tsx')).runContextTrendUserSwitchBrowserTest()
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAppStore } from "@/app/useAppStore";
import type { ContextTrendResponse } from "@/app/tools/api";
import ContextTrendPanel from "./ContextTrendPanel";

const BOT = "trend-fixture";
const snapshot = (user: string, tokens: number): ContextTrendResponse => {
  const row: ContextTrendResponse["latest"][number] = {
    turn_id: `turn-${user}`, bot_id: BOT, created_at: "2026-10-27T12:00:00Z",
    session_start: "clean", resident_tokens: tokens, resident_source: "claude_sdk_context",
    cli_total_tokens: tokens, tool_result_tokens: 0,
    categories: [{ name: "Skills", tokens, is_deferred: false }],
  };
  return { bot_id: BOT, days: 90, truncated: false, latest: [row], series: [row] };
};

export async function runContextTrendUserSwitchBrowserTest(): Promise<void> {
  const previousUser = useAppStore.getState().selectedUser;
  const previousExpanded = localStorage.getItem("bawthub.contextTrend.expanded");
  const originalFetch = window.fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["bots"], [{ slug: BOT, name: "Trend fixture", agent_backend: "claude-code" }]);
  client.setQueryData(["bot-colors"], []);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const requests: string[] = [];
  let releaseSecondA: (() => void) | undefined;
  let secondAResponseReturned!: () => void;
  const secondAResponse = new Promise<void>((resolve) => { secondAResponseReturned = resolve; });
  let releaseB: (() => void) | undefined;
  let aReads = 0;
  window.fetch = (async (input, init) => {
    const url = new URL(String(input), location.href);
    if (!url.pathname.endsWith("/turn-logs/context-trend")) return originalFetch(input, init);
    const user = url.searchParams.get("user_id") ?? "";
    requests.push(user);
    if (user === "owner-a" && ++aReads === 2) {
      await new Promise<void>((resolve) => { releaseSecondA = resolve; });
      secondAResponseReturned();
    }
    if (user === "owner-b") {
      await new Promise<void>((resolve) => { releaseB = resolve; });
    }
    return Response.json(snapshot(user, user === "owner-a" ? 80000 : 12000));
  }) as typeof fetch;
  const until = async (check: () => boolean) => {
    const deadline = performance.now() + 15_000;
    while (performance.now() < deadline) {
      if (check()) return;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    throw new Error(`Trend fixture timed out: ${JSON.stringify({ requests, text: host.textContent?.slice(0, 800) })}`);
  };
  try {
    localStorage.setItem("bawthub.contextTrend.expanded", "true");
    useAppStore.getState().setSelectedUser("owner-a");
    flushSync(() => root.render(<QueryClientProvider client={client}><ContextTrendPanel pageBot={BOT} onSelectTurn={() => {}} /></QueryClientProvider>));
    await until(() => (host.textContent ?? "").includes("80,000"));

    const oldRefetch = client.invalidateQueries({ queryKey: ["context-trend", "owner-a", BOT] });
    await until(() => !!releaseSecondA);
    flushSync(() => useAppStore.getState().setSelectedUser("owner-b"));
    await until(() => !!releaseB);
    if ((host.textContent ?? "").includes("80,000")) throw new Error("Old user's trend remained visible after switch");

    releaseB?.();
    await until(() => (host.textContent ?? "").includes("12,000"));
    releaseSecondA?.();
    await secondAResponse;
    await oldRefetch;
    await until(() => client.isFetching({ queryKey: ["context-trend", "owner-a", BOT] }) === 0);
    flushSync(() => {});
    if ((host.textContent ?? "").includes("80,000") || !requests.includes("owner-b")) {
      throw new Error(`Late old response changed the new user's chart: ${JSON.stringify(requests)}`);
    }
  } finally {
    releaseB?.();
    releaseSecondA?.();
    flushSync(() => root.unmount());
    client.clear();
    host.remove();
    window.fetch = originalFetch;
    useAppStore.getState().setSelectedUser(previousUser);
    if (previousExpanded === null) localStorage.removeItem("bawthub.contextTrend.expanded");
    else localStorage.setItem("bawthub.contextTrend.expanded", previousExpanded);
  }
}
