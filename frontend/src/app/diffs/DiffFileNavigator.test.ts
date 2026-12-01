import assert from "node:assert/strict";
import { mock, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DiffDocumentEntry } from "./document";

mock.module("@/app/_components/FileTypeIcon", {
  defaultExport: () => React.createElement("span", { "aria-hidden": true }),
});
test("wide changed-files rail keeps long names on one line and exposes the full path", async () => {
  const { default: DiffFileNavigator } = await import("./DiffFileNavigator");
  const path = "src/llm_bawt/service/test_delivery_shutdown_handoff_pg.py";
  const entry: DiffDocumentEntry = {
    id: "file-1", repoKey: "llm-bawt", repoLabel: "LLM-BAWT", path,
    oldPath: null, changeKind: "modified", additions: 96, deletions: 3,
    source: { kind: "workspace", repoId: "llm-bawt", staged: false, untracked: false },
    sourceLabel: "Live working tree", groupKey: "llm-bawt", groupLabel: "LLM-BAWT",
    hasContent: true, binary: false, truncated: false, content: null,
  };
  const html = renderToStaticMarkup(React.createElement(DiffFileNavigator, {
    entries: [entry], activeId: entry.id, onSelect: () => {}, presentation: "rail",
  }));
  assert.match(html, /title="LLM-BAWT\/src\/llm_bawt\/service\/test_delivery_shutdown_handoff_pg\.py"/);
  assert.match(html, /min-w-0 flex-1 truncate whitespace-nowrap font-mono text-body font-semibold/);
  assert.match(html, /block truncate whitespace-nowrap font-mono text-caption/);
  assert.doesNotMatch(html, /break-all/);

  const sheet = renderToStaticMarkup(React.createElement(DiffFileNavigator, {
    entries: [entry], activeId: entry.id, onSelect: () => {}, presentation: "sheet",
  }));
  assert.match(sheet, /min-w-0 flex-1 break-all font-mono text-body font-semibold/);
  assert.match(sheet, /block break-all font-mono text-caption/);
  assert.doesNotMatch(sheet, /truncate whitespace-nowrap font-mono/);
});
