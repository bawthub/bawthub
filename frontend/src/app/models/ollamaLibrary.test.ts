/** TASK-3715: what a search means and which library version it names. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { contextLabel, libraryTarget, matchVersions, versionOnServer, versionTag, type LibraryVersion } from "./ollamaLibrary";

const version = (...tags: string[]): LibraryVersion => ({ tags, size: "1GB", context_length: null, input: null });

test("links and tagged names go to one model; other text searches", () => {
  assert.deepEqual(libraryTarget("sample4", "ollama"), { kind: "search", value: "sample4" });
  assert.deepEqual(libraryTarget("sample4:", "ollama"), { kind: "search", value: "sample4" });
  assert.deepEqual(libraryTarget("Sample 4", "ollama"), { kind: "search", value: "Sample 4" });
  assert.deepEqual(libraryTarget("sample4:9b", "ollama"), { kind: "versions", value: "sample4:9b" });
  assert.deepEqual(libraryTarget("owner/sample4", "ollama"), { kind: "versions", value: "owner/sample4" });
  assert.deepEqual(libraryTarget("https://ollama.com/library/sample4", "ollama"), { kind: "versions", value: "sample4" });
  assert.equal(libraryTarget("  ", "ollama"), null);
});

test("Hugging Face takes words, and links to a model or its owner (TASK-5064)", () => {
  const both = (query: string) => [libraryTarget(query, "ollama")?.kind ?? null, libraryTarget(query, "huggingface")?.kind ?? null];
  assert.deepEqual(both("Sample 4"), ["search", "search"]);
  assert.deepEqual(both("Maker/Tiny-GGUF"), ["search", "search"], "capitals can't be an Ollama name");
  assert.deepEqual(both("maker/tiny"), ["versions", "search"]);
  assert.deepEqual(both("sample4:9b"), ["versions", null]);
  assert.deepEqual(both("https://ollama.com/library/sample4"), ["versions", null]);
  assert.deepEqual(both("https://huggingface.co/Maker"), [null, "search"]);
  assert.deepEqual(both("https://huggingface.co/Maker/"), [null, "search"]);
  assert.deepEqual(both("hf.co/Maker/Tiny-GGUF:Q4_K_M"), [null, "versions"]);
  assert.deepEqual(both("ollama run hf.co/Maker/Tiny-GGUF"), [null, "versions"]);
});

test("a version is found by its label, and on the server under either address", () => {
  const file: LibraryVersion = { ...version("Tiny-Q4_K_M.gguf"), label: "Q4_K_M" };
  const name = "huggingface.co/Maker/Tiny-GGUF";
  assert.deepEqual(matchVersions({ name, tag: "q4_k_m", versions: [file, version("Tiny-Q8_0.gguf")] }), { exact: true, versions: [file] });
  assert.equal(versionOnServer(name, file, ["hf.co/Maker/Tiny-GGUF:Q4_K_M"]), true);
  assert.equal(versionOnServer(name, file, ["hf.co/Maker/Tiny-GGUF:Q8_0"]), false);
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
