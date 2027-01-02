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
  assert.match(html, /data-middle-ellipsis="true" title="test_delivery_shutdown_handoff_pg\.py"/);
  assert.match(html, /block truncate whitespace-nowrap font-mono text-caption/);
  assert.doesNotMatch(html, /break-all/);

  const sheet = renderToStaticMarkup(React.createElement(DiffFileNavigator, {
    entries: [entry], activeId: entry.id, onSelect: () => {}, presentation: "sheet",
  }));
  assert.match(sheet, /data-middle-ellipsis="true" title="test_delivery_shutdown_handoff_pg\.py"/);
  assert.match(sheet, /block truncate whitespace-nowrap font-mono text-caption/);
  assert.doesNotMatch(sheet, /break-all/);
});

test("a file action sits beside the button that opens the file, and an empty list keeps its footer", async () => {
  const { default: DiffFileNavigator } = await import("./DiffFileNavigator");
  const entry: DiffDocumentEntry = {
    id: "file-1", repoKey: "sample", repoLabel: "sample", path: "src/a.ts",
    oldPath: null, changeKind: "modified", additions: 1, deletions: 0,
    source: { kind: "workspace", repoId: "sample", staged: false, untracked: false },
    sourceLabel: "Live working tree", groupKey: "sample", groupLabel: "sample",
    hasContent: true, binary: false, truncated: false, content: null,
  };
  const render = (entries: DiffDocumentEntry[]) => renderToStaticMarkup(React.createElement(DiffFileNavigator, {
    entries, activeId: null, onSelect: () => {}, presentation: "sheet",
    actions: {
      rowAction: (id: string) => ({ label: "Ignore", ariaLabel: `Ignore ${id}`, run: () => {} }),
      footer: React.createElement("p", null, "Ignored (1)"),
    },
  }));
  assert.match(render([entry]), /<\/button>(?:<span[^>]*>src\/<\/span>)?<\/div><\/div><button[^>]*aria-label="Ignore file-1"/);
  const empty = render([]);
  assert.match(empty, /No files to review.*Ignored \(1\)/s);
  assert.doesNotMatch(empty, /No files match/);
});
