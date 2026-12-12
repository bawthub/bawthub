import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// TASK-2509: the chat display preference hides the live changed-files dock
// entirely (no wrapper left behind) and shows it by default.
let visible: boolean | undefined;
mock.module("@/lib/preferences", {
  namedExports: {
    usePreference: <T,>(_key: string, fallback: T) => [visible ?? fallback, () => {}],
  },
});
mock.module("./useLiveChangedFilesHydration", { namedExports: { useLiveChangedFilesHydration: () => {} } });
mock.module("./ChangedFilesRow", { defaultExport: () => <div data-row="1" /> });
mock.module("./ConversationChangedFilesCard", { defaultExport: () => null });
mock.module("./useChangedFilesDock", {
  namedExports: {
    useChangedFilesDock: () => ({
      summary: { turn_id: "t", files: [], total_files: 1, total_additions: 1, total_deletions: 0 },
      live: true, conversation: {}, latestTurn: null,
    }),
  },
});

async function render() {
  const { default: Dock } = await import("./ChangedFilesDock");
  return renderToStaticMarkup(<MemoryRouter><Dock botId="bot" userId="user" sessionId={null} messages={[]} bottomOffset={0} /></MemoryRouter>);
}

test("dock is shown by default", async () => {
  visible = undefined;
  assert.match(await render(), /data-row/);
});

test("dock renders nothing when summaries are hidden", async () => {
  visible = false;
  assert.equal(await render(), "");
});

test("visibility defaults on and uses a stable key", async () => {
  const mod = await import("./changedFilesVisibility");
  assert.equal(mod.DEFAULT_CHANGED_FILES_VISIBLE, true);
  assert.equal(mod.CHANGED_FILES_VISIBLE_KEY, "chat-changed-files-visible");
});
