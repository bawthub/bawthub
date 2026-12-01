import assert from "node:assert/strict";
import { test } from "node:test";
import { hrefQueryMatches, withTrackedRepoRows } from "./trackedRepoRows";
import type { ResolvedMainMenuItem } from "./types";

const link = (id: string, destinationKey: string, children: ResolvedMainMenuItem[] = []): ResolvedMainMenuItem => ({
  kind: "LINK", id, destinationKey, label: id, description: "", icon: "lucide:FolderGit2", tone: "teal",
  href: `/${destinationKey}`, external: false, activePath: `/${destinationKey}`, matchExact: false, hidden: false, shortcutHref: `/${destinationKey}`, children,
});

test("adds one row per tracked repo under Repos only", () => {
  const items = [link("main-repos", "repos"), link("main-bots", "bots")];
  const out = withTrackedRepoRows(items, [{ id: "r1", name: "alpha" }, { id: "r 2", name: "beta" }]);
  const repos = out[0] as ResolvedMainMenuItem;
  assert.deepEqual(repos.children.map((c) => [c.label, (c as ResolvedMainMenuItem).href]), [
    ["alpha", "/repos?repo=r1"],
    ["beta", "/repos?repo=r%202"],
  ]);
  assert.equal(out[1], items[1]);
  assert.equal(items[0].children.length, 0, "input not mutated");
});

test("leaves Repos alone with no repos or with saved rows", () => {
  const items = [link("main-repos", "repos")];
  assert.equal(withTrackedRepoRows(items, []), items);
  const saved = [link("main-repos", "repos", [link("x", "repos")])];
  assert.equal(withTrackedRepoRows(saved, [{ id: "r1", name: "a" }])[0], saved[0]);
});

test("query rows are current only when their params match", () => {
  assert.equal(hrefQueryMatches("/bots", ""), true);
  assert.equal(hrefQueryMatches("/repos?repo=r1", "repo=r1&file=a.ts"), true);
  assert.equal(hrefQueryMatches("/repos?repo=r1", "repo=r2"), false);
  assert.equal(hrefQueryMatches("/repos?repo=r1", ""), false);
});
