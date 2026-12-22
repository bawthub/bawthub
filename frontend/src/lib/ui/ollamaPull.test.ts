/** TASK-3715: offering an Ollama library download. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { formatBytes, ollamaLibraryName, ollamaPullOffer, upstreamUrl } from "./ollamaPull";

test("a typed name or a pasted ollama.com URL becomes the model name", () => {
  assert.equal(ollamaLibraryName("qwen4:35b-a3b"), "qwen4:35b-a3b");
  assert.equal(ollamaLibraryName(" https://ollama.com/library/qwen4:35b-a3b "), "qwen4:35b-a3b");
  assert.equal(ollamaLibraryName("ollama.com/library/smollm:135m/"), "smollm:135m");
  assert.equal(ollamaLibraryName("Qwen 4"), null);
  assert.equal(ollamaLibraryName("https://example.com/library/x"), null);
  assert.equal(ollamaLibraryName(""), null);
});

test("the download is offered only for a name that isn't pulled", () => {
  const pulled = ["qwen3:8b", "smollm:latest"];
  assert.equal(ollamaPullOffer("qwen4:35b-a3b", pulled), "qwen4:35b-a3b");
  assert.equal(ollamaPullOffer("qwen3:8b", pulled), null);
  assert.equal(ollamaPullOffer("smollm", pulled), null);
  assert.equal(ollamaPullOffer("qwen", pulled), "qwen");
  assert.equal(ollamaPullOffer("not a name", pulled), null);
});

test("a name whose download just failed isn't offered again until the search changes", () => {
  assert.equal(ollamaPullOffer("nope:1b", [], "nope:1b"), null);
  assert.equal(ollamaPullOffer("nope", [], "nope:latest"), null);
  assert.equal(ollamaPullOffer("nope:2b", [], "nope:1b"), "nope:2b");
  assert.equal(ollamaPullOffer("nope:1b", [], null), "nope:1b");
});

test("Ollama listing names the selected access; other providers don't", () => {
  assert.equal(upstreamUrl("ollama", "echo ollama"), "/api/chat/proxy/v1/models/upstream?provider=ollama&access=echo%20ollama");
  assert.equal(upstreamUrl("ollama", ""), "/api/chat/proxy/v1/models/upstream?provider=ollama");
  assert.equal(upstreamUrl("openai", "openai-api"), "/api/chat/proxy/v1/models/upstream?provider=openai");
});

test("sizes read in plain units", () => {
  assert.equal(formatBytes(23_500_000_000), "23.5 GB");
  assert.equal(formatBytes(91_000_000), "91 MB");
});
