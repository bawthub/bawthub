import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMediaCaptionChanged } from "./mediaCaptions";
import { normalizeHistoryAttachment } from "../app/chat/history/normalize";

test("media_caption_changed frames parse to asset and caption", () => {
  assert.deepEqual(
    parseMediaCaptionChanged({ _type: "media_caption_changed", asset_id: "ma_1", caption: " A cat. " }),
    { assetId: "ma_1", caption: "A cat." },
  );
  assert.equal(parseMediaCaptionChanged({ _type: "other", asset_id: "ma_1", caption: "x" }), null);
  assert.equal(parseMediaCaptionChanged({ _type: "media_caption_changed", asset_id: "ma_1", caption: "  " }), null);
});

test("history attachments keep their caption", () => {
  const raw = {
    asset_id: "ma_1", kind: "image", mime_type: "image/webp",
    urls: { thumb: "/v1/uploads/ma_1/thumb", preview: "/v1/uploads/ma_1/preview", original: "/v1/uploads/ma_1" },
  };
  assert.equal(normalizeHistoryAttachment(raw)?.caption, undefined);
  assert.equal(normalizeHistoryAttachment({ ...raw, caption: "A cat." })?.caption, "A cat.");
});
