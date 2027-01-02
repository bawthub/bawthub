/**
 * Characterization tests for the history helpers extracted from ChatUI.tsx
 * (TASK-193 phase 1). These lock in the behavior of the pure normalization
 * + reconciliation functions so later refactors can prove "no change".
 *
 * Run (host, no dep needed): npx -y tsx --test src/app/chat/history/normalize.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  proxifyUploadUrl,
  normalizeHistoryAttachment,
  normalizeHistoryPayload,
  normalizeHistoryMessages,
  normalizeHistoryTurnStats,
  parseHistoryScope,
} from "./normalize";
import {
  pickBestTextCandidate,
  extractResponseTextFromTurnDetail,
  mapTurnLogsToMessages,
} from "./turnLogMessages";
import type { Message } from "../useChatStore";

test("forward pagination prefers explicit has_newer over the older-direction alias", () => {
  assert.equal(normalizeHistoryPayload({ has_more: false, has_newer: true }, "newer").hasMore, true);
  assert.equal(normalizeHistoryPayload({ has_more: true, has_newer: false }, "newer").hasMore, false);
  assert.equal(normalizeHistoryPayload({ has_more: false, has_newer: true }).hasMore, false);
});

test("forward pagination intentionally falls back to has_more for legacy payloads", () => {
  assert.equal(normalizeHistoryPayload({ has_more: true }, "newer").hasMore, true);
  assert.equal(normalizeHistoryPayload({ has_more: false }, "newer").hasMore, false);
  assert.equal(normalizeHistoryPayload({ has_more: true, has_newer: null }, "newer").hasMore, true);
});

// ---- normalize.ts ----------------------------------------------------------

test("proxifyUploadUrl rewrites /v1/uploads/ to /api/chat/uploads/", () => {
  assert.equal(proxifyUploadUrl("/v1/uploads/abc/thumb"), "/api/chat/uploads/abc/thumb");
  assert.equal(proxifyUploadUrl("/other/path"), "/other/path");
  assert.equal(proxifyUploadUrl("https://x/v1/uploads/abc"), "https://x/v1/uploads/abc");
});

test("normalizeHistoryAttachment maps snake_case row and proxies URLs", () => {
  const row = {
    asset_id: "a1",
    kind: "image",
    mime_type: "image/png",
    width: 100,
    height: 50,
    urls: { thumb: "/v1/uploads/a1/t", preview: "/v1/uploads/a1/p", original: "/v1/uploads/a1/o", full: "/v1/uploads/a1/full" },
  };
  assert.deepEqual(normalizeHistoryAttachment(row), {
    assetId: "a1",
    kind: "image",
    mimeType: "image/png",
    width: 100,
    height: 50,
    urls: {
      full: "/api/chat/uploads/a1/full",
      thumb: "/api/chat/uploads/a1/t",
      preview: "/api/chat/uploads/a1/p",
      original: "/api/chat/uploads/a1/o",
    },
  });
});

test("normalizeHistoryAttachment drops malformed rows", () => {
  assert.equal(normalizeHistoryAttachment(null), null);
  assert.equal(normalizeHistoryAttachment("x"), null);
  assert.equal(normalizeHistoryAttachment({ kind: "image" }), null); // no asset_id
  assert.equal(
    normalizeHistoryAttachment({ asset_id: "a", kind: "video", mime_type: "video/mp4", urls: {} }),
    null, // non-image kind
  );
  assert.equal(
    normalizeHistoryAttachment({
      asset_id: "a", kind: "image", mime_type: "image/png",
      urls: { thumb: "/t", preview: "/p" }, // missing original
    }),
    null,
  );
});

test("normalizeHistoryPayload: bare array form", () => {
  const out = normalizeHistoryPayload([
    { id: "m1", role: "user", content: "hi", timestamp: 1000 },
    {
      id: "m2",
      role: "assistant",
      content: "hello",
      timestamp: 1001,
      reply_to_message_id: "m1",
    },
  ]);
  assert.equal(out.hasMore, false);
  assert.equal(out.oldestTimestamp, null);
  assert.equal(out.messages.length, 2);
  assert.equal(out.messages[0].id, "m1");
  assert.equal(out.messages[0].role, "user");
  assert.equal(out.messages[0].animate, false);
  assert.equal(out.messages[1].replyToMessageId, "m1");
});

test("normalizeHistoryPayload restores persisted interrupt anchors", () => {
  const out = normalizeHistoryPayload({
    messages: [{
      id: "interrupt-1",
      role: "user",
      content: "change direction",
      timestamp: 1001,
      interrupt_source_message_id: "source-1",
      interrupt_content_offset: 42,
    }],
  });

  assert.equal(out.messages[0].interruptSourceMessageId, "source-1");
  assert.equal(out.messages[0].interruptContentOffset, 42);
});

test("normalizeHistoryPayload preserves canonical, legacy, and unknown authors", () => {
  const out = normalizeHistoryPayload({
    messages: [
      {
        id: "canonical",
        role: "user",
        content: "from snark",
        author: {
          entity_type: "bot",
          entity_id: "snark",
          status: "canonical",
          display_name: "Snark",
          color: "cyan",
          avatar: "🔪",
          avatar_render: "data:image/svg+xml,snark",
        },
      },
      {
        id: "legacy",
        role: "user",
        content: "old operator row",
        author: {
          entity_type: "user",
          entity_id: "operator",
          status: "legacy",
          display_name: "Operator",
          color: "sky",
        },
      },
      {
        id: "unknown",
        role: "user",
        content: "unresolved",
        author: {
          entity_type: null,
          entity_id: null,
          status: "unknown",
          display_name: "Unknown participant",
          color: "slate",
        },
      },
    ],
  });

  assert.deepEqual(out.messages.map((message) => message.author), [
    {
      entityType: "bot",
      entityId: "snark",
      status: "canonical",
      displayName: "Snark",
      color: "cyan",
      avatar: "🔪",
      avatarRender: "data:image/svg+xml,snark",
      presentationResolved: true,
    },
    {
      entityType: "user",
      entityId: "operator",
      status: "legacy",
      displayName: "Operator",
      color: "sky",
      avatar: null,
      avatarRender: null,
      presentationResolved: true,
    },
    {
      entityType: null,
      entityId: null,
      status: "unknown",
      displayName: "Unknown participant",
      color: "slate",
      avatar: null,
      avatarRender: null,
      presentationResolved: true,
    },
  ]);
});

test("system-authored user-role history remains visible with its own author", () => {
  const { messages } = normalizeHistoryPayload({
    messages: [
      {
        id: "continuation",
        role: "user",
        content: "Continuation notice",
        timestamp: 1000,
        author: {
          entity_type: "system",
          entity_id: "approval-continuation:mcp",
          status: "canonical",
          display_name: "System continuation",
          color: "slate",
        },
      },
      { id: "reply", role: "assistant", content: "Ready", timestamp: 1001 },
    ],
  });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "user");
  assert.equal(messages[0].content, "Continuation notice");
  assert.equal(messages[0].author?.entityType, "system");
  assert.equal(messages[0].author?.entityId, "approval-continuation:mcp");
  assert.equal(messages[0].author?.displayName, "System continuation");
});

test("normalizeHistoryPayload does not infer a missing author from role", () => {
  const out = normalizeHistoryPayload([
    { id: "m1", role: "user", content: "legacy unresolved" },
  ]);
  assert.equal(out.messages[0].author?.status, "unknown");
  assert.equal(out.messages[0].author?.entityId, null);
});

test("normalizeHistoryPayload: object form with has_more + oldest_timestamp", () => {
  const out = normalizeHistoryPayload({
    messages: [{ id: "m1", role: "assistant", content: "yo", timestamp: 2000 }],
    has_more: true,
    oldest_timestamp: 1234.5,
  });
  assert.equal(out.hasMore, true);
  assert.equal(out.oldestTimestamp, 1234.5);
  assert.equal(out.messages.length, 1);
});

test("normalizeHistoryPayload: unknown role coerces to assistant; junk yields empty", () => {
  const out = normalizeHistoryPayload({ messages: [{ id: "m", role: "tool", content: "x" }] });
  assert.equal(out.messages[0].role, "assistant");
  assert.deepEqual(normalizeHistoryPayload(42), { messages: [], hasMore: false, oldestTimestamp: null });
  assert.deepEqual(normalizeHistoryPayload(null), { messages: [], hasMore: false, oldestTimestamp: null });
});

test("normalizeHistoryMessages bumps non-increasing timestamps by 0.001", () => {
  const out = normalizeHistoryMessages([
    { id: "a", role: "user", content: "1", timestamp: 100 },
    { id: "b", role: "assistant", content: "2", timestamp: 100 }, // equal → bump
    { id: "c", role: "user", content: "3", timestamp: 50 }, // earlier → bump past prev
  ] as Message[]);
  assert.equal(out[0].timestamp, 100);
  assert.equal(out[1].timestamp, 100.001);
  // Float arithmetic: 100.001 + 0.001 — assert within epsilon, not exact.
  assert.ok(Math.abs((out[2].timestamp as number) - 100.002) < 1e-9);
});

test("normalizeHistoryMessages synthesizes stable unique ids for id-less messages", () => {
  const out = normalizeHistoryMessages([
    { role: "user", content: "same", timestamp: 100 },
    { role: "user", content: "same", timestamp: 100 },
  ] as Message[]);
  assert.ok(out[0].id && out[0].id.startsWith("history:"));
  assert.ok(out[1].id && out[1].id.startsWith("history:"));
  assert.notEqual(out[0].id, out[1].id); // occurrence counter disambiguates
  assert.equal(out[0].animate, false);
});

test("parseHistoryScope extracts scope fields, tolerates absence", () => {
  assert.equal(parseHistoryScope(null), null);
  assert.equal(parseHistoryScope({}), null);
  assert.deepEqual(parseHistoryScope({ scope: { usedUserFilter: true, botId: "b", userId: null } }), {
    usedUserFilter: true,
    botId: "b",
    userId: null,
  });
  assert.deepEqual(parseHistoryScope({ scope: { usedUserFilter: "yes" } }), {
    usedUserFilter: undefined,
    botId: undefined,
    userId: undefined,
  });
});

// ---- turnLogMessages.ts ----------------------------------------------------

test("pickBestTextCandidate prefers longest plain text over JSON blobs", () => {
  const candidates = new Set<string>([
    '{"a":1}',
    "short",
    "a much longer plain text answer",
  ]);
  assert.equal(pickBestTextCandidate(candidates), "a much longer plain text answer");
  assert.equal(pickBestTextCandidate(new Set()), "");
  // JSON-only pool falls back to longest JSON
  assert.equal(pickBestTextCandidate(new Set(['{"a":1}', '{"bb":22}'])), '{"bb":22}');
});

test("extractResponseTextFromTurnDetail digs through OpenAI-style nesting", () => {
  const text = extractResponseTextFromTurnDetail({
    response: { choices: [{ message: { content: "the real answer from choices" } }] },
    response_preview: "prev",
  });
  assert.equal(text, "the real answer from choices");
});

test("mapTurnLogsToMessages expands turns chronologically into user/assistant pairs", async () => {
  // No `id` on turns → no detail fetch attempted (network-free).
  const messages = await mapTurnLogsToMessages([
    { created_at: "2026-01-02T00:00:00Z", user_prompt: "newer q", response_preview: "newer a" },
    { created_at: "2026-01-01T00:00:00Z", user_prompt: "older q", response_preview: "older a" },
  ], { botId: "bot", userId: "operator" });
  assert.equal(messages.length, 4);
  assert.deepEqual(
    messages.map((m) => [m.role, m.content]),
    [
      ["user", "older q"],
      ["assistant", "older a"],
      ["user", "newer q"],
      ["assistant", "newer a"],
    ],
  );
  // Skips empty sides
  const sparse = await mapTurnLogsToMessages([{ user_prompt: "only q" }], { botId: "bot", userId: "operator" });
  assert.equal(sparse.length, 1);
  assert.equal(sparse[0].role, "user");
});


// ---- TASK-847: file-kind attachments -----------------------------------------

test("normalizeHistoryAttachment accepts kind=file with only original(+download)", () => {
  const att = normalizeHistoryAttachment({
    asset_id: "ma_file1",
    kind: "file",
    mime_type: "application/pdf",
    width: null,
    height: null,
    filename: "report.pdf",
    size_bytes: 12345,
    urls: { original: "/v1/uploads/ma_file1", download: "/v1/uploads/ma_file1?download=1" },
  });
  assert.ok(att);
  assert.equal(att!.kind, "file");
  assert.equal(att!.filename, "report.pdf");
  assert.equal(att!.sizeBytes, 12345);
  assert.equal(att!.urls.original, "/api/chat/uploads/ma_file1");
  assert.equal(att!.urls.download, "/api/chat/uploads/ma_file1?download=1");
  assert.equal(att!.urls.thumb, undefined);
  assert.equal(att!.width, undefined);
});

test("normalizeHistoryAttachment: legacy image rows without kind still normalize", () => {
  const att = normalizeHistoryAttachment({
    asset_id: "ma_img1",
    mime_type: "image/webp",
    width: 100,
    height: 50,
    urls: { thumb: "/v1/uploads/ma_img1/thumb", preview: "/v1/uploads/ma_img1/preview", original: "/v1/uploads/ma_img1" },
  });
  assert.ok(att);
  assert.equal(att!.kind, "image");
  assert.equal(att!.urls.thumb, "/api/chat/uploads/ma_img1/thumb");
  assert.equal(att!.urls.preview, "/api/chat/uploads/ma_img1/preview");
});

test("normalizeHistoryAttachment: image missing thumb/preview or unknown kind is dropped", () => {
  assert.equal(
    normalizeHistoryAttachment({ asset_id: "x", kind: "image", mime_type: "image/webp", urls: { original: "/v1/uploads/x" } }),
    null,
  );
  assert.equal(
    normalizeHistoryAttachment({ asset_id: "x", kind: "video", mime_type: "video/mp4", urls: { original: "/v1/uploads/x" } }),
    null,
  );
});

test("history rows carry persisted turn stats (model, usage, completion)", () => {
  const usage = {
    input_tokens: 2,
    cache_read_tokens: 187731,
    cache_creation_tokens: 1060,
    output_tokens: 442,
    context_window: 250000,
    access_path: { key: "anthropic-api", vendor: "anthropic", protocol: "anthropic-messages", auth_mechanism: "api_key" },
  };
  const { messages } = normalizeHistoryPayload({
    messages: [
      { id: "u1", role: "user", content: "hi", timestamp: 1_760_000_000 },
      {
        id: "a1",
        role: "assistant",
        content: "hello",
        timestamp: 1_760_000_001,
        reply_to_message_id: "u1",
        model: "claude-opus-5-5-1m@anthropic-api",
        token_usage: usage,
        completed_at: 1_760_000_042.5,
      },
    ],
  });
  const assistant = messages.find((message) => message.id === "a1");
  assert.equal(assistant?.model, "claude-opus-5-5-1m@anthropic-api");
  assert.deepEqual(assistant?.tokenUsage, usage);
  assert.equal(assistant?.completedAt, 1_760_000_042.5);
});

test("only a reply the server flagged is marked as having no tool calls", () => {
  assert.deepEqual(normalizeHistoryTurnStats({ no_tools_recorded: true }), { noToolsRecorded: true });
  assert.deepEqual(normalizeHistoryTurnStats({ no_tools_recorded: null }), {});
  assert.deepEqual(normalizeHistoryTurnStats({}), {});
});

test("TASK-1501: a stored quota snapshot rides the history row; null or malformed is dropped", () => {
  const snap = { provider: "p1", fetched_at: 1_760_000_040, limits: [] };
  assert.deepEqual(normalizeHistoryTurnStats({ quota_snapshot: snap }), { quotaSnapshot: snap });
  assert.deepEqual(normalizeHistoryTurnStats({ quota_snapshot: null }), {});
  assert.deepEqual(normalizeHistoryTurnStats({ quota_snapshot: { provider: "p1", limits: [] } }), {});
});

test("malformed or missing turn stats leave the row untouched", () => {
  assert.deepEqual(normalizeHistoryTurnStats({}), {});
  assert.deepEqual(
    normalizeHistoryTurnStats({ model: "", token_usage: { input_tokens: "1" }, completed_at: Number.NaN }),
    {},
  );
});
