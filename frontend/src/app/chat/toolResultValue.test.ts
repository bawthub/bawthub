import assert from "node:assert/strict";
import test from "node:test";

import { omitRedundantPrompt, senseToolResult } from "./toolResultValue";

const generatedImage = {
  asset_id: "ma_01KZ7H85ZP53K24Y41PNX2C2EP",
  prompt: "Create a polished monogram",
  media_type: "image",
  width: 1024,
  height: 1024,
};

test("senses JSON nested in a Claude SDK MCP content-block array", () => {
  const blocks = [
    { media_type: "image/jpeg", omitted: true, type: "image" },
    { text: JSON.stringify(generatedImage, null, 2), type: "text" },
  ];
  const expected = {
    kind: "json" as const,
    value: generatedImage,
    text: JSON.stringify(generatedImage, null, 2),
  };

  assert.deepEqual(senseToolResult(JSON.stringify(blocks)), expected);
  assert.deepEqual(senseToolResult(blocks), expected);
});

test("senses JSON nested in an MCP content envelope", () => {
  const result = {
    content: [{ type: "text", text: JSON.stringify({ ok: true, count: 2 }) }],
    isError: false,
  };

  assert.deepEqual(senseToolResult(result), {
    kind: "json",
    value: { ok: true, count: 2 },
    text: JSON.stringify({ ok: true, count: 2 }, null, 2),
  });
});

test("preserves ordinary MCP text without wrapping it as JSON", () => {
  assert.deepEqual(
    senseToolResult(JSON.stringify([{ type: "text", text: "Image generation queued" }])),
    { kind: "text", text: "Image generation queued" },
  );
});

test("renders ordinary arrays as structured JSON", () => {
  const value = [{ id: 1 }, { id: 2 }];
  assert.deepEqual(senseToolResult(value), {
    kind: "json",
    value,
    text: JSON.stringify(value, null, 2),
  });
});

test("does not discard multiple text content blocks", () => {
  const result = [
    { type: "text", text: "first" },
    { type: "text", text: "second" },
  ];

  assert.deepEqual(senseToolResult(result), {
    kind: "text",
    text: "first\nsecond",
  });
});

test("decodes a truncated MCP wrapper without pretending its partial JSON is complete", () => {
  const inner = JSON.stringify({ id: "123", title: "Line one\nLine two", details: "x".repeat(3000) }, null, 2);
  const full = JSON.stringify([{ text: inner, type: "text" }]);
  const preview = full.slice(0, 2000);
  const meta = { previewChars: 2000, totalChars: full.length, complete: true, available: true };
  const result = senseToolResult(preview, meta);
  assert.equal(result.kind, "text");
  assert.ok(result.text.startsWith('{\n  "id": "123",\n  "title": "Line one\\nLine two"'));
  assert.ok(!result.text.startsWith('[{"text":'));
  assert.deepEqual(senseToolResult(preview), { kind: "text", text: preview });
});

test("drops only an incomplete Unicode escape at the preview edge", () => {
  const full = '[{"text":"before\\u263a after","type":"text"}]';
  const unicodeStart = full.indexOf("\\u263a");
  const preview = full.slice(0, unicodeStart + 3);
  assert.equal(senseToolResult(preview, {
    previewChars: preview.length, totalChars: full.length, complete: true, available: true,
  }).text, "before");
});

test("decodes complete MCP blocks followed by a truncated block", () => {
  const first = JSON.stringify({ id: "first", title: "Confirmed" }, null, 2);
  const second = JSON.stringify({ id: "second", details: "x".repeat(3000) }, null, 2);
  const full = JSON.stringify([{ text: first, type: "text" }, { text: second, type: "text" }]);
  const preview = full.slice(0, 2000);
  assert.ok(preview.includes('},{"text":"'));
  const result = senseToolResult(preview, {
    previewChars: preview.length, totalChars: full.length, complete: true, available: true,
  });
  assert.equal(result.kind, "text");
  assert.ok(result.text.startsWith(`${first}\n{\n  "id": "second",\n  "details": "xxx`));
  assert.ok(!result.text.includes('[{"text":'));
  assert.ok(!result.text.endsWith('}]'));
});

test("keeps arbitrary incomplete JSON as raw text", () => {
  const meta = { previewChars: 12, totalChars: 2000, complete: true, available: true };
  const arbitrary = '{"text":"partial';
  assert.deepEqual(senseToolResult(arbitrary, meta), { kind: "text", text: arbitrary });
});

test("omits an echoed prompt when it exactly matches the request", () => {
  assert.deepEqual(
    omitRedundantPrompt(
      { asset_id: "ma_1", prompt: "same prompt", revised_prompt: "better prompt" },
      { prompt: "same prompt", aspect_ratio: "1:1" },
    ),
    { asset_id: "ma_1", revised_prompt: "better prompt" },
  );
});

test("keeps a response prompt when it differs from the request", () => {
  const result = { asset_id: "ma_1", prompt: "different prompt" };
  assert.equal(omitRedundantPrompt(result, { prompt: "request prompt" }), result);
});

test("a payload with a meaningful sibling is shown whole", () => {
  for (const value of [
    { success: false, error: "disk full", message: "Upload finished" },
    { output: "partial", exit_code: 2 },
    { data: [1], total: 40 },
  ]) {
    assert.deepEqual(senseToolResult(value), { kind: "json", value, text: JSON.stringify(value, null, 2) });
  }
});

test("records in a list, and keys beside content blocks, are not cut to their text", () => {
  const failed = { type: "message", text: "deploy failed", status: "failed", error: "boom" };
  for (const [value, shown] of [
    [{ result: [failed] }, failed],
    [{ content: [{ type: "text", text: "Saved" }], total: 40 }, { content: [{ type: "text", text: "Saved" }], total: 40 }],
  ]) {
    assert.deepEqual(senseToolResult(value), { kind: "json", value: shown, text: JSON.stringify(shown, null, 2) });
  }
  assert.deepEqual(
    senseToolResult({ content: [{ type: "text", text: "Saved" }], structuredContent: { saved: true }, isError: false }),
    { kind: "text", text: "Saved" },
  );
});

test("a payload beside only wrapper details is still unwrapped", () => {
  for (const value of [
    { success: true, message: "Saved" },
    { type: "text", text: "Saved", annotations: null },
    { stdout: "Saved", stderr: "", exit_code: 0 },
  ]) {
    assert.deepEqual(senseToolResult(value), { kind: "text", text: "Saved" });
  }
});
