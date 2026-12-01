// TASK-977: generated-image previews must survive tool_end → activity
// refresh → turn completion → hard reload, without duplicate cards/images.
import assert from "node:assert/strict";
import test from "node:test";

import {
  mapToolEventsByMessageId,
  mergeActivityCalls,
  upsertStreamingToolCall,
  type ToolCallEvent,
  type ToolCallItem,
} from "./agentActivity";
import { normalizeHistoryAttachments } from "../history/normalize";

const envelope = (id: string) => ({
  asset_id: id,
  kind: "image",
  mime_type: "image/webp",
  width: 512,
  height: 512,
  urls: { thumb: `/v1/uploads/${id}/thumb`, preview: `/v1/uploads/${id}/preview`, original: `/v1/uploads/${id}` },
});

const historyEvent = (calls: ToolCallItem[]): ToolCallEvent => ({
  turn_id: "turn-1",
  message_id: "msg-1",
  turn_ended_at: "2026-09-29T00:00:10Z",
  created_at: "2026-09-29T00:00:00Z",
  tool_calls: calls,
});

const imageCall = (extra: Partial<ToolCallItem> = {}): ToolCallItem => ({
  index: 1,
  iteration: 1,
  name: "generate_image",
  arguments: { prompt: "a dog in the snow" },
  result: "saved",
  status: "completed",
  call_id: "call-img",
  ...extra,
});

/** The live tool_end card: exactly what handleToolEnd stamps. */
function liveCard() {
  return upsertStreamingToolCall([], {
    messageId: "msg-1",
    turnId: "turn-1",
    name: "generate_image",
    arguments: { prompt: "a dog in the snow" },
    result: "saved",
    status: "completed",
    callId: "call-img",
    iteration: 1,
    index: 1,
    attachments: normalizeHistoryAttachments([envelope("ma_a")]),
  });
}

test("history call attachments hydrate the card with proxied upload URLs", () => {
  const cards = mapToolEventsByMessageId([historyEvent([imageCall({ attachments: [envelope("ma_a")] })])])["msg-1"];
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].attachments?.map((a) => a.assetId), ["ma_a"]);
  assert.equal(cards[0].attachments?.[0].urls.preview, "/api/chat/uploads/ma_a/preview");
});

test("flash→disappear: activity refresh with a media-less row keeps the live preview", () => {
  // Pre-TASK-977 rows (or a lagging refresh) carry no attachments; that must
  // never erase what tool_end already stamped.
  const refreshed = mapToolEventsByMessageId([historyEvent([imageCall()])])["msg-1"];
  assert.equal(refreshed[0].attachments, undefined);
  const merged = mergeActivityCalls(liveCard(), refreshed);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].attachments?.map((a) => a.assetId), ["ma_a"]);
});

test("refresh with durable attachments merges into one card with one image", () => {
  const refreshed = mapToolEventsByMessageId([historyEvent([imageCall({ attachments: [envelope("ma_a")] })])])["msg-1"];
  const merged = mergeActivityCalls(liveCard(), refreshed);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].attachments?.map((a) => a.assetId), ["ma_a"]);
});

test("hard reload (no live state) still shows the preview", () => {
  const reloaded = mergeActivityCalls(
    [],
    mapToolEventsByMessageId([historyEvent([imageCall({ attachments: [envelope("ma_a")] })])])["msg-1"],
  );
  assert.deepEqual(reloaded[0].attachments?.map((a) => a.assetId), ["ma_a"]);
});

test("multiple images stay per-call and ordered; failed call has no preview", () => {
  const cards = mapToolEventsByMessageId([historyEvent([
    imageCall({ attachments: [envelope("ma_a"), envelope("ma_b")] }),
    imageCall({ index: 2, call_id: "call-img-2", attachments: [envelope("ma_c")] }),
    imageCall({ index: 3, call_id: "call-fail", is_error: true, result: "quota exceeded", attachments: [] }),
  ])])["msg-1"];
  assert.deepEqual(cards.map((c) => c.attachments?.map((a) => a.assetId)), [["ma_a", "ma_b"], ["ma_c"], undefined]);
});

test("malformed attachment entries drop out instead of rendering broken media", () => {
  const cards = mapToolEventsByMessageId([historyEvent([
    imageCall({ attachments: [{ asset_id: "x", kind: "image" }, "junk", envelope("ma_a")] }),
  ])])["msg-1"];
  assert.deepEqual(cards[0].attachments?.map((a) => a.assetId), ["ma_a"]);
});
