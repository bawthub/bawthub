import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// TASK-2509: the chat display preference hides the live changed-files dock
// entirely (no wrapper left behind) and shows it by default.
let visible: boolean | undefined;
let away = false;
mock.module("@/lib/preferences", {
  namedExports: {
    usePreference: <T,>(_key: string, fallback: T) => [visible ?? fallback, () => {}],
  },
});
mock.module("./useLiveChangedFilesHydration", { namedExports: { useLiveChangedFilesHydration: () => {} } });
mock.module("./ChangedFilesDialog", { defaultExport: () => null });
mock.module("./useChangedFilesDock", {
  namedExports: {
    useChangedFilesDock: () => ({
      summary: { turn_id: "t", files: [{ turn_id: "t", repo_key: "sample", path: "src/a.ts", change_kind: "modified", additions: 1, binary: false, truncated: false, has_content: true }], total_files: 1, total_additions: 1, total_deletions: 0 },
      live: true, conversation: {}, latestTurn: null,
    }),
  },
});

async function render() {
  const { default: Dock } = await import("./ChangedFilesDock");
  return renderToStaticMarkup(<Dock botId="bot" userId="user" sessionId={null} messages={[]} away={away} />);
}

test("dock sums changes up per repository, without file names or a link away", async () => {
  visible = undefined;
  const html = await render();
  assert.match(html, /data-changed-files-dock.*sample: 1 file, 1 additions.*Full diff/s);
  assert.doesNotMatch(html, /a\.ts|<a /);
});

test("dock renders nothing while reading history", async () => {
  visible = undefined;
  away = true;
  assert.equal(await render(), "");
  away = false;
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
