import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ThreadCard from "./ThreadCard";
import type { ThreadMeta } from "./threads/useThreadStore";

const NOOP = () => {};
const thread: ThreadMeta = {
  id: "00000000-0000-4000-8000-000000000001",
  botId: "snark",
  title: "Review TASK-938",
  titleSource: "user",
  firstMessageText: null,
  initiatedBy: null,
  status: "active",
  startedAt: "2026-09-26T16:03:05.747Z",
  endedAt: null,
  archivedAt: null,
  firstMessageAt: null,
  lastActivityAt: "2026-09-26T16:03:05.747Z",
  messageCount: 1,
  turnCount: 1,
  firstUserMessage: null,
  lastUserMessage: "Open TASK-938",
  summary: null,
  model: null,
  forkedFrom: null,
};

test("thread title and response preview keep real task quicklinks", () => {
  const html = renderToStaticMarkup(
    <ThreadCard
      thread={thread}
      selected={false}
      renaming={false}
      renameDraft=""
      deleting={false}
      saving={false}
      onSelect={NOOP}
      onStartRename={NOOP}
      onRenameDraftChange={NOOP}
      onCommitRename={NOOP}
      onCancelRename={NOOP}
      onStartDelete={NOOP}
      onConfirmDelete={NOOP}
      onCancelDelete={NOOP}
    />,
  );
  assert.equal((html.match(/href="\/tasks\/tasks\/TASK-938"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /\/tasks\/projects\?task=/);
});
