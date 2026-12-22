/** TASK-3715: what a search means and which library version it names. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { contextLabel, libraryTarget, matchVersions, versionOnServer, versionTag, type LibraryVersion } from "./ollamaLibrary";

const version = (...tags: string[]): LibraryVersion => ({ tags, size: "1GB", context_length: null, input: null });

test("links and tagged names go to one model; other text searches", () => {
  assert.deepEqual(libraryTarget("sample4"), { kind: "search", value: "sample4" });
  assert.deepEqual(libraryTarget("sample4:"), { kind: "search", value: "sample4" });
  assert.deepEqual(libraryTarget("Sample 4"), { kind: "search", value: "Sample 4" });
  assert.deepEqual(libraryTarget("sample4:9b"), { kind: "versions", value: "sample4:9b" });
  assert.deepEqual(libraryTarget("owner/sample4"), { kind: "versions", value: "owner/sample4" });
  assert.deepEqual(libraryTarget("https://ollama.com/library/sample4"), { kind: "versions", value: "sample4" });
  assert.equal(libraryTarget("  "), null);
});

test("a typed tag narrows to it, then to close ones, then shows all", () => {
  const versions = [version("latest", "9b"), version("9b-q8"), version("70b")];
  const match = (tag: string | null) => matchVersions({ name: "sample4", tag, versions });
  assert.deepEqual(match("9b"), { exact: true, versions: [versions[0]] });
  assert.deepEqual(match("70"), { exact: false, versions: [versions[2]] });
  assert.deepEqual(match("zz"), { exact: false, versions });
  assert.deepEqual(match(null), { exact: false, versions });
});

test("a version is named by its specific tag and known on the server by any of them", () => {
  const both = version("latest", "9b");
  assert.equal(versionTag(both, null), "9b");
  assert.equal(versionTag(both, "latest"), "latest");
  assert.equal(versionTag(version("latest"), null), "latest");
  assert.equal(versionOnServer("sample4", both, ["sample4"]), true);
  assert.equal(versionOnServer("sample4", both, ["sample4:70b"]), false);
});

test("context windows read in binary thousands", () => {
  assert.equal(contextLabel(131072), "128K context");
  assert.equal(contextLabel(1048576), "1M context");
});
