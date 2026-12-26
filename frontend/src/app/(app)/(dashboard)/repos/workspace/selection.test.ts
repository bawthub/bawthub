import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceFile, WorkspaceGroup } from "@/lib/repoWorkspace";
import { involvedGroups, liveSelection } from "./selection";

function file(path: string, readOnly = false): WorkspaceFile {
  return {
    repoId: "repo1", repoKey: "repo1", repoName: "repo1", repoPath: "repo1", path, staged: false,
    status: "M", submodule: false, added: 1, deleted: 0, readOnly,
  } as WorkspaceFile;
}
function group(id: string, fileKeys: string[]): WorkspaceGroup {
  return { id, kind: "bot", title: id, fileKeys, repoIds: ["repo1"], botIds: [id] };
}

test("an unchanged selection keeps its identity so the rail does not re-set state", () => {
  const selected = new Set(["a", "b"]);
  assert.equal(liveSelection(selected, { a: file("a.ts"), b: file("b.ts") }), selected);
});

test("a selected file that left the workspace is pruned", () => {
  const selected = new Set(["a", "gone"]);
  const live = liveSelection(selected, { a: file("a.ts") });
  assert.notEqual(live, selected);
  assert.deepEqual([...live], ["a"]);
});

test("a selected file that became read-only is pruned", () => {
  const live = liveSelection(new Set(["a", "b"]), { a: file("a.ts"), b: file("b.ts", true) });
  assert.deepEqual([...live], ["a"]);
});

test("a filtered rail still supplies every group that owns a selected file", () => {
  const all = [group("al", ["a"]), group("byte", ["b"]), group("nova", ["c"])];
  // The filter shows only "al", but "b" was selected before filtering.
  const visible = all.filter((g) => g.id === "al");
  const selected = new Set(["a", "b"]);
  assert.deepEqual(involvedGroups(visible, selected).map((g) => g.id), ["al"], "filtered groups would drop byte");
  assert.deepEqual(involvedGroups(all, selected).map((g) => g.id), ["al", "byte"]);
});
