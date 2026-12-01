import assert from "node:assert/strict";
import test from "node:test";

import {
  fetchCompleteToolResult,
  fetchToolResultPage,
  formatResultTokens,
  mergeToolResultMeta,
  normalizeToolResultMeta,
  rawToolResultUrl,
  toolResultNeedsInspector,
  toolResultPageUrl,
  ToolResultUnavailableError,
} from "./toolResultApi";

const originalFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("normalizes additive metadata and tolerates absent fields", () => {
  assert.equal(normalizeToolResultMeta(null), undefined);
  assert.deepEqual(normalizeToolResultMeta({
    record_id: 42,
    preview_chars: 2000,
    total_chars: 19000,
    total_bytes: 19500,
    total_tokens: 4750,
    sha256: "abc",
    content_type: "text/plain",
    complete: true,
    available: true,
  }), {
    recordId: 42,
    previewChars: 2000,
    totalChars: 19000,
    totalBytes: 19500,
    totalTokens: 4750,
    skillContextTokens: undefined,
    sha256: "abc",
    contentType: "text/plain",
    complete: true,
    available: true,
    legacy: false,
  });
});

test("Skill badge uses persisted skill size, not the launcher result", () => {
  const meta = normalizeToolResultMeta({
    total_tokens: 8, skill_context_tokens: 2400, preview_chars: 25,
    complete: true, available: false,
  });
  assert.deepEqual(formatResultTokens(meta, "Launching skill", "Skill"), [
    "~2.4k", "tok", "medium", "Estimated tokens in loaded SKILL.md (not the tool acknowledgment)",
  ]);
  assert.deepEqual(formatResultTokens(meta, "Launching skill", "Bash"), [
    "8", "tok", "low", "Approximate tokens this result added to context",
  ]);
  const legacy = normalizeToolResultMeta({ total_tokens: 8, preview_chars: 25 });
  assert.equal(formatResultTokens(legacy, "Launching skill", "Skill"), null);
  assert.equal(formatResultTokens(undefined, "Launching skill", "Skill"), null);
  assert.equal(mergeToolResultMeta(meta, legacy)?.skillContextTokens, 2400);
});

test("metadata merge is sticky when replay omits or weakens fields", () => {
  const rich = normalizeToolResultMeta({
    record_id: 42,
    preview_chars: 2000,
    total_chars: 19000,
    total_bytes: 19500,
    complete: true,
    available: true,
  });
  const replay = normalizeToolResultMeta({ preview_chars: 250, available: false });
  assert.deepEqual(mergeToolResultMeta(rich, replay), rich);
});

test("inspector action appears only when metadata says preview is incomplete or legacy unknown", () => {
  assert.equal(toolResultNeedsInspector(undefined), false);
  assert.equal(toolResultNeedsInspector({ previewChars: 20, totalChars: 20, complete: true, available: true }), false);
  assert.equal(toolResultNeedsInspector({ previewChars: 20, totalChars: 40, complete: true, available: true }), true);
  assert.equal(toolResultNeedsInspector({ previewChars: 20, complete: null, available: false, legacy: true }), true);
});

test("builds paged and raw URLs through the generic chat proxy", () => {
  assert.equal(
    toolResultPageUrl(42, "Snark Bot", "operator+test", 65_536, 1024),
    "/api/chat/tool-calls/42/result?bot_id=Snark+Bot&user_id=operator%2Btest&offset=65536&limit=1024",
  );
  assert.equal(
    rawToolResultUrl(42, "Snark Bot", "operator+test"),
    "/api/chat/tool-calls/42/result/raw?bot_id=Snark+Bot&user_id=operator%2Btest",
  );
});

test("fetches and validates one page", async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({
    record_id: 42,
    content_type: "text/plain",
    offset: 0,
    content: "abc",
    total_chars: 6,
    total_bytes: 6,
    sha256: "hash",
    complete: true,
    next_offset: 3,
  }), { status: 200, headers: { "content-type": "application/json" } });

  const page = await fetchToolResultPage(42, "snark", "operator", 0);
  assert.equal(page.content, "abc");
  assert.equal(page.nextOffset, 3);
});

test("reassembles every page in order", async () => {
  const offsets: number[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "https://dev.bawthub.com");
    const offset = Number(url.searchParams.get("offset"));
    offsets.push(offset);
    const content = offset === 0 ? "abc" : "def";
    return new Response(JSON.stringify({
      record_id: 42,
      content_type: "text/plain",
      offset,
      content,
      total_chars: 6,
      total_bytes: 6,
      sha256: "hash",
      complete: true,
      next_offset: offset === 0 ? 3 : null,
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  assert.equal(await fetchCompleteToolResult(42, "snark", "operator"), "abcdef");
  assert.deepEqual(offsets, [0, 3]);
});

test("maps 404 to an honest unavailable error", async () => {
  globalThis.fetch = async () => new Response("missing", { status: 404 });
  await assert.rejects(
    fetchToolResultPage(42, "snark", "operator", 0),
    ToolResultUnavailableError,
  );
});

test("forwards AbortSignal to paging requests", async () => {
  const controller = new AbortController();
  globalThis.fetch = async (_input, init) => {
    assert.equal(init?.signal, controller.signal);
    throw new DOMException("Aborted", "AbortError");
  };
  controller.abort();
  await assert.rejects(
    fetchToolResultPage(42, "snark", "operator", 0, controller.signal),
    (error: unknown) => error instanceof DOMException && error.name === "AbortError",
  );
});
