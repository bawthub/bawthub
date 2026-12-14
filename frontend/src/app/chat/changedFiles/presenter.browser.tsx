// TASK-972: replay live /new and refresh through the real query hook + card.
// Run on dev: (await import('/src/app/chat/changedFiles/presenter.browser.tsx'))
//   .runChangedFilesPresenterBrowserTests()
// All requests/writes are isolated to a synthetic bot; no session is rotated.
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ChangedFilesTurnCard from "./ChangedFilesTurnCard";
import { useConversationChangedFiles } from "./useConversationChangedFiles";
import { applyChangedFilesFrame } from "./useChangedFilesLiveSync";
import { selectVisibleChangedFilesTurnId } from "./presenter";
import { buildAssistantCommitPatch } from "../stream/buildAssistantCommitPatch";
import type { ChangedFileEntry, ChangedFilesSummary, ConversationChangedFilesSummary } from "./types";

const file = (turn: string, path: string): ChangedFileEntry => ({
  turn_id: turn, repo_key: "test-repo", repo_label: "Test repository", path,
  change_kind: "modified", additions: 2, deletions: 1,
  binary: false, truncated: false, has_content: true, commit_state: "pending",
});
const summary = (turn: string, files: ChangedFileEntry[]): ChangedFilesSummary => ({
  turn_id: turn, files, total_files: files.length,
  total_additions: files.length * 2, total_deletions: files.length,
});
const old = summary("earlier", [file("earlier", "earlier.ts")]);
const current = summary("current", [file("current", "current.ts")]);
const empty = summary("reset", []);
const later = summary("later", [file("later", "later.ts")]);
const aggregate = (summaries: ChangedFilesSummary[]): ConversationChangedFilesSummary => ({
  ...summary(summaries.at(-1)?.turn_id ?? "", summaries.flatMap(s => s.files)),
  turn_ids: summaries.map(s => s.turn_id),
  history_files: summaries.flatMap(s => s.files),
});

export async function runChangedFilesPresenterBrowserTests() {
  const botId = `presenter-test-${crypto.randomUUID()}`;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requests: string[] = [];
  const commits: Array<{ turn: string; session: string | null | undefined; files: number }> = [];
  const results: Array<{ name: string; ok: boolean; text: string }> = [];
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;z-index:99999;overflow:auto;background:#0f172a;padding:8px";
  document.body.append(host);
  const root = createRoot(host);
  const originalFetch = window.fetch;
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.searchParams.get("bot_id") === botId) {
      const anchor = url.searchParams.get("anchor_turn_id") ?? "";
      requests.push(anchor);
      const scopes = anchor === "current" ? [old, current] : anchor === "later" ? [later] : [];
      return Promise.resolve(Response.json({
        session_id: scopes.length ? (anchor === "later" ? "new-session" : "old-session") : null,
        summary: { ...aggregate(scopes), bot_id: botId, user_id: "test-user" },
        other_summary: aggregate(scopes.filter(s => s.turn_id !== anchor)),
      }));
    }
    return originalFetch(input, init);
  };
  function Fixture({ summaries }: { summaries: Array<ChangedFilesSummary | null | undefined> }) {
    const anchor = selectVisibleChangedFilesTurnId(summaries);
    const data = useConversationChangedFiles({
      botId, userId: "test-user", sessionId: null, anchorTurnId: anchor,
    });
    return <>{summaries.map((s, index) => s && s.total_files > 0 && (
      <div key={`${s.turn_id}:${index}`} data-test-turn={s.turn_id}>
        <ChangedFilesTurnCard summary={s} aggregate={data.summary}
          otherTurns={data.otherSummary} loadingAggregate={data.isLoading} sessionId={data.resolvedSessionId}
          onCommit={s.turn_id === (data.presenterTurnId ?? anchor)
            ? async (scope, session) => { commits.push({ turn: scope.turn_id, session, files: scope.total_files }); }
            : undefined} />
      </div>
    ))}</>;
  }
  const render = (summaries: Array<ChangedFilesSummary | null | undefined>) => flushSync(() => {
    root.render(<QueryClientProvider client={client}><MemoryRouter>
      <Fixture summaries={summaries} />
    </MemoryRouter></QueryClientProvider>);
  });
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 20));
      if (!client.isFetching()) { await new Promise(r => setTimeout(r, 40)); return; }
    }
    throw new Error("Query did not settle");
  };
  const check = (name: string, owner: string, count: number, other: boolean) => {
    const node = host.querySelector(`[data-test-turn="${owner}"]`);
    const text = node?.textContent ?? "";
    results.push({ name, ok: text.includes("Conversation changes") &&
      text.includes(`${count} pending or unverified`) && text.includes("Commit all") &&
      text.includes("Commit turn") && text.includes("Other files") === other,
      text: text.slice(0, 400) });
  };
  try {
    render([old, current]); await settle();
    check("initial full conversation card", "current", 2, true);
    const resetPatch = buildAssistantCommitPatch({
      id: "reset-message", content: "Session reset", timestamp: new Date().toISOString(), changedFiles: empty,
    });
    render([old, current, resetPatch.changedFiles]); await settle();
    check("live /new handoff preserves card and other files", "current", 2, true);
    // Already-mounted clients can retain empty metadata until their next reload.
    render([old, current, empty, null, { ...empty, turn_id: "reset-again" }]); await settle();
    check("legacy empty summaries and repeated /new preserve card", "current", 2, true);
    const commit = [...host.querySelectorAll<HTMLButtonElement>('[data-test-turn="current"] button')]
      .find(button => button.textContent === "Commit all");
    commit?.click(); await settle();
    results.push({ name: "commit retains original session and full scope", ok:
      commits.length === 1 && commits[0].session === "old-session" && commits[0].files === 2, text: JSON.stringify(commits) });
    // TASK-3207: the new session's turn end arrives as a frame, not a re-read.
    applyChangedFilesFrame(client, {
      _type: "changed_files_changed", bot_id: botId, user_id: "test-user", session_id: "new-session",
      active: true, at: Date.now(), summary: { ...aggregate([later]), bot_id: botId, user_id: "test-user" },
      other_summary: aggregate([]),
    });
    render([old, current, empty, later]); await settle();
    check("a real changed-files turn in the new session takes ownership", "later", 1, false);
    // A reload (resync) re-reads with the visible anchor.
    render([old, current]); await client.resetQueries(); await settle();
    check("history reload matches original card", "current", 2, true);
    results.push({ name: "never query an empty reset anchor", ok: requests.every(a => a === "current" || a === "later"), text: JSON.stringify(requests) });
    return results;
  } finally {
    flushSync(() => root.unmount());
    client.clear(); host.remove(); window.fetch = originalFetch;
  }
}
