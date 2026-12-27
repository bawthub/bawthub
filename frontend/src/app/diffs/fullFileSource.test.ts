import assert from "node:assert/strict";
import test from "node:test";
import type { DiffDocumentEntry } from "./document";
import { diffFullFileSource, filesystemFileSource } from "./fullFileSource";

const signal = () => new AbortController().signal;
function entry(extra: Partial<DiffDocumentEntry> = {}): DiffDocumentEntry {
  return {
    id: "fixture", repoKey: "repo", repoLabel: "Repo", path: "new.ts", oldPath: null,
    changeKind: "modified", additions: 1, deletions: 1,
    source: { kind: "snapshot", turnId: "turn", snapshotVersion: "v1", capturedAt: "2026-11-15" },
    sourceLabel: "Saved turn snapshot", groupKey: "repo", groupLabel: "Repo",
    hasContent: true, binary: false, truncated: false,
    content: { queryKey: ["capture", "v1"], staleTime: Infinity,
      fetch: async () => ({ oldText: "before\n", newText: "captured after\n", binary: false, truncated: false }) },
    ...extra,
  };
}

test("saved versions use full captured sides and explicit provenance, never today's disk", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("must not fall back to disk"); });
  const source = diffFullFileSource(entry());
  assert.match(source.label, /Saved turn snapshot · v1 · 2026-11-15 · after version/);
  assert.deepEqual(await source.load(signal()), { kind: "text", text: "captured after\n", truncated: false });
});

test("renames use destination bytes; deleted versions use labelled before bytes", async () => {
  const renamed = diffFullFileSource(entry({ oldPath: "old.ts", changeKind: "renamed" }));
  assert.equal(renamed.path, "new.ts");
  assert.equal((await renamed.load(signal()) as { text: string }).text, "captured after\n");
  const deleted = diffFullFileSource(entry({ oldPath: "old.ts", changeKind: "deleted" }));
  assert.equal(deleted.path, "old.ts");
  assert.match(deleted.label, /before deletion/);
  assert.equal((await deleted.load(signal()) as { text: string }).text, "before\n");
});

test("staged and historical commit versions do not substitute working-tree contents", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("wrong version"); });
  const staged = diffFullFileSource(entry({ source: { kind: "workspace", repoId: "repo", staged: true, untracked: false }, sourceLabel: "Live staged" }));
  assert.match(staged.label, /Live staged · after version/);
  assert.equal((await staged.load(signal()) as { text: string }).text, "captured after\n");
  const commit = diffFullFileSource(entry({ source: { kind: "commit", repoId: "repo", taskRef: "TASK-947", commit: "abc123" }, sourceLabel: "Task commits" }));
  assert.match(commit.label, /Task commits · abc123 · after version/);
  assert.equal((await commit.load(signal()) as { text: string }).text, "captured after\n");
});

test("working and untracked files read current disk explicitly and report missing files", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    calls.push(String(url)); return new Response("{}", { status: 404 });
  });
  for (const untracked of [false, true]) {
    const source = diffFullFileSource(entry({ source: { kind: "workspace", repoId: "repo/one", staged: false, untracked } }));
    assert.match(source.label, /Current working tree · not a historical snapshot/);
    assert.equal((await source.load(signal())).kind, "unavailable");
  }
  assert.equal(calls[0], "/api/repos/repo%2Fone/file?file=new.ts");
  await filesystemFileSource(".hidden/file name").load(signal());
  assert.match(calls[2], /path=\.hidden%2Ffile\+name/);
});

test("missing captures and binary files are honest states; truncation survives", async () => {
  assert.equal((await diffFullFileSource(entry({ hasContent: false, content: null })).load(signal())).kind, "unavailable");
  assert.equal((await diffFullFileSource(entry({ binary: true })).load(signal())).kind, "binary");
  assert.equal((await diffFullFileSource(entry({ truncated: true })).load(signal()) as { truncated: boolean }).truncated, true);
});

test("cache identities change when net task-commit versions change", () => {
  const first = entry();
  const second = entry({ content: { ...first.content!, queryKey: ["capture", "v2"] } });
  assert.notEqual(diffFullFileSource(first).key, diffFullFileSource(second).key);
});

test("a refused file says why", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Only an admin can open this file." }, { status: 403 }));
  assert.deepEqual(await filesystemFileSource(".env").load(signal()), { kind: "unavailable", reason: "Only an admin can open this file." });
});
