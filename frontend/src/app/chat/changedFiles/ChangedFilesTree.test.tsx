import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import type { DiffDocumentEntry } from "../../diffs/document";
import type { ChangedFileEntry } from "./types";
import { snapshotEntryId } from "./diffDocument";

let opened: { entries: DiffDocumentEntry[]; initialId: string } | null = null;
mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });
mock.module("../../diffs/DiffDocumentModal", { defaultExport: (props: NonNullable<typeof opened>) => {
  opened = props;
  return null;
} });
const win = new Window({ url: "https://example.test/chat/tree" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const file = (path: string, repo = "alpha"): ChangedFileEntry => ({
  turn_id: "saved-turn", repo_key: repo, repo_label: repo, path,
  has_content: true, change_kind: "modified", snapshot_version: "saved-version",
  additions: 2, deletions: 1, binary: false, truncated: false,
});

test("nested and repository disclosures are independent and keep historical leaf/decision identity", async () => {
  const { default: ChangedFilesRow } = await import("./ChangedFilesRow");
  const { createRoot } = await import("react-dom/client");
  const files = [file("/tmp/alpha/src/a.ts"), file("src/nested/b.ts"), file("src/a.ts", "beta")];
  const decisions: Array<[ChangedFileEntry[], boolean]> = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<MemoryRouter><ChangedFilesRow expanded
      summary={{ turn_id: "saved-turn", files, total_files: 3, total_additions: 6, total_deletions: 3 }}
      onDecision={async (entries, ignored) => { decisions.push([entries, ignored]); }}
    /></MemoryRouter>));
    const sections = host.querySelectorAll("section");
    const folders = () => Array.from(sections[0].querySelectorAll<HTMLButtonElement>("button[aria-expanded]"));
    assert.equal(host.querySelectorAll("[data-changed-file-row]").length, 3);
    assert.equal(folders()[1].title, "src");
    assert.equal(folders()[1].querySelector('[aria-label="2 files"]')?.textContent, "2");
    assert.ok(folders().every((button) => button.classList.contains("min-h-7")), "repo and nested folder controls stay compact");
    await act(async () => folders()[2].click());
    assert.equal(folders()[2].getAttribute("aria-expanded"), "false");
    assert.equal(sections[0].querySelectorAll("[data-changed-file-row]").length, 1);
    assert.equal(sections[1].querySelectorAll("[data-changed-file-row]").length, 1);
    await act(async () => folders()[0].click());
    assert.equal(sections[0].querySelectorAll("[data-changed-file-row]").length, 0);
    await act(async () => folders()[0].click());
    assert.equal(folders()[2].getAttribute("aria-expanded"), "false", "nested state survives parent disclosure");
    const leaf = sections[0].querySelector<HTMLButtonElement>('[aria-label="Open modified diff for src/a.ts"]')!;
    assert.ok(leaf.classList.contains("min-h-6"), "file rows keep their historical 24 px height");
    await act(async () => leaf.click());
    assert.equal(opened?.initialId, snapshotEntryId(files[0]));
    assert.deepEqual(opened?.entries.map((entry) => entry.source.kind), ["snapshot", "snapshot", "snapshot"]);
    assert.ok(opened?.entries[0].content?.queryKey.includes(files[0].path), "snapshot fetch retains original absolute path");
    const ignore = sections[0].querySelector<HTMLButtonElement>('[aria-label="Ignore src/a.ts"]')!;
    assert.ok(ignore.classList.contains("h-6") && ignore.classList.contains("w-6"), "ignore does not enlarge the file row");
    await act(async () => ignore.click());
    assert.equal(decisions[0][0][0], files[0]);
    assert.equal(decisions[0][1], true);
    const link = host.querySelector<HTMLAnchorElement>('a[aria-label="Open full diff viewer"]')!;
    assert.equal(link.getAttribute("href"), "/repos?scope=turn&turn=saved-turn");
    assert.ok(["h-8", "w-8", "sm:h-7", "sm:w-7"].every((name) => link.classList.contains(name)));
    const header = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    assert.ok(["min-h-8", "sm:min-h-7"].every((name) => header.classList.contains(name)), "summary retains historical responsive density");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    opened = null;
  }
});
