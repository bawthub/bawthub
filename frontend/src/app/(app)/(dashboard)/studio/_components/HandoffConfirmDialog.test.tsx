import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import HandoffConfirmDialog, { renderSummary } from "./HandoffConfirmDialog";
import type { PendingHandoff } from "../_lib/localVideoFlow";

const offer = { operations: [] } as unknown as PendingHandoff["offer"];

test("video consent shows the requested resolution, aspect and duration", () => {
  const pending: PendingHandoff = {
    kind: "video", offer, user: "u",
    request: { prompt: "p", provider: "local-video", media_type: "video", aspect_ratio: "9:16", resolution: "720p", duration: 3 },
  };
  const html = renderToStaticMarkup(<HandoffConfirmDialog pending={pending} busy={false} onConfirm={() => {}} onCancel={() => {}} />);
  assert.match(html, /720p · 9:16 · 3 seconds\./);
  assert.doesNotMatch(html, /16:9/);
});

test("render summary falls back to the server defaults", () => {
  assert.equal(renderSummary({ prompt: "p", aspect_ratio: "1:1" } as never), "480p · 1:1 · 5 seconds.");
  assert.equal(renderSummary({ prompt: "p" } as never), "480p · 16:9 · 5 seconds.");
});
