import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ChangedFileEntry, ChangedFilesSummary, ConversationChangedFilesSummary } from "./changedFiles/types";

mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });
mock.module("../diffs/DiffDocumentModal", { defaultExport: () => null });
mock.module("./BotAvatar", { namedExports: { BotAvatar: () => null } });
const win = new Window({ url: "https://example.test/chat/cache-only" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("cache-only assistant turn keeps Show ignored and Restore reachable with zero actionable totals", async () => {
  const { AssistantTurn } = await import("./AssistantTurn");
  const { createRoot } = await import("react-dom/client");
  const file: ChangedFileEntry = {
    turn_id: "cache-only", repo_key: "repo", repo_label: "project",
    path: "pkg/__pycache__/module.pyc", change_kind: "deleted",
    ignored: true, binary: true, truncated: false, has_content: false,
    snapshot_version: "a".repeat(64), provenance: "command_observation",
  };
  const summary: ChangedFilesSummary = {
    turn_id: file.turn_id, files: [file], total_files: 0, total_additions: 0, total_deletions: 0,
  };
  const aggregate: ConversationChangedFilesSummary = {
    ...summary, files: [], history_files: [file], turn_ids: [file.turn_id], bot_id: "test", user_id: "viewer",
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let commits = 0;
  try {
    await act(async () => root.render(<MemoryRouter><QueryClientProvider client={client}>
      <AssistantTurn content="Done" calls={[]} streaming={false} botId="test" palette={null}
        author={{ entityType: "bot", entityId: "test", status: "canonical", displayName: "Test",
          color: "#888", avatar: null, avatarRender: null, presentationResolved: true }}
        changedFiles={summary} conversationChangedFiles={aggregate}
        conversationChangedFilesSessionId="session"
        onCommitChangedFiles={async () => { commits++; }} />
    </QueryClientProvider></MemoryRouter>));
    const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button")];
    const toggle = buttons().find(b => b.textContent?.includes("Show ignored (1)"));
    assert.ok(toggle, "real AssistantTurn must retain the card even when total_files is zero");
    await act(async () => toggle.click());
    assert.ok(host.querySelector('[aria-label="Restore pkg/__pycache__/module.pyc"]'));
    assert.ok(host.querySelector("[data-changed-file-row]"));
    assert.equal(buttons().filter(b => /^Commit (all|turn)$/.test(b.textContent ?? "")).length, 0);
    assert.equal(commits, 0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
  }
});
