import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { Window } from "happy-dom";
import type { ChangedFileEntry } from "./types";

mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });
mock.module("../../diffs/DiffDocumentModal", { defaultExport: () => null });

test("long command-observed paths use folder ancestry and bound optional tags", async () => {
  const { default: ChangedFilesRow } = await import("./ChangedFilesRow");
  const path = "pkg/__pycache__/extremely-long-filename.cpython-312.pyc";
  const entry: ChangedFileEntry = {
    turn_id: "turn", repo_key: "repo", repo_label: "project", path,
    change_kind: "deleted", commit_state: "unknown", provenance: "command_observation",
    binary: true, truncated: true, has_content: false,
    identity_status: "resolved", workspace_repo_id: "project", workspace_id: "task",
    workspace_kind: "isolated", repo_relative_path: path,
    git_branch: "vex/TASK-2055-changed-files-command-cache-defaults".repeat(3),
  };
  const html = renderToStaticMarkup(<MemoryRouter><ChangedFilesRow expanded
    summary={{ turn_id: "turn", files: [entry], total_files: 1, total_additions: 0, total_deletions: 0 }}
  /></MemoryRouter>);
  const document = new Window().document;
  document.body.innerHTML = html;
  const name = document.querySelector("[data-changed-file-name]")!;
  assert.equal(name.textContent, "extremely-long-filename.cpython-312.pyc");
  assert.ok(name.classList.contains("min-w-0"));
  assert.ok(name.classList.contains("truncate"));
  assert.ok(!name.classList.contains("shrink-0"));
  const directory = document.querySelector('button[title="pkg/__pycache__"]')!;
  assert.ok(directory.textContent?.includes("pkg/__pycache__"));
  assert.equal(directory.getAttribute("aria-expanded"), "true");
  assert.ok(directory.classList.contains("min-h-7"));
  assert.ok(document.querySelector("[data-changed-file-row] > div > div")!.classList.contains("min-h-6"), "unavailable/binary files retain compact height too");
  assert.equal(document.querySelectorAll("[data-changed-file-directory]").length, 0, "ancestry is not repeated on every leaf");
  const tags = document.querySelector("[data-changed-file-tags]")!;
  assert.ok(tags.classList.contains("hidden"), "metadata yields on the narrowest rows");
  assert.ok(tags.classList.contains("max-w-[45%]"), "all metadata together yields most space to the path");
  assert.ok(tags.querySelector('[title^="isolated"]')!.classList.contains("max-w-[10ch]"));
  assert.ok(tags.parentElement!.classList.contains("overflow-hidden"));
  assert.match(tags.parentElement!.getAttribute("title")!, /via command.*binary.*truncated/);
  assert.equal(document.querySelector('[title="Deleted"]')!.textContent, "D");
  assert.ok(document.querySelector('[title^="Unverified"]'), "state remains outside the clipped path");
});
