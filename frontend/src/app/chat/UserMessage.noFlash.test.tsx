import React from "react";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { normalizeMessageAuthor } from "./messageAuthor";
import type { Message } from "./useChatStore";
import { UserMessage } from "./UserMessage";
import { claimEntryAnimation, forgetLocalPreview, measureLocalImage, rememberLocalPreview } from "./localAttachmentPreview";

// TASK-3693: sending a message (above all with an image) must not flash when
// the optimistic row turns into the uploaded/persisted one.

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
after(() => queryClient.clear());
const author = normalizeMessageAuthor({ entity_type: "user", entity_id: "fixture-user", status: "canonical", display_name: "Operator", color: "sky" });
const LOCAL = "data:image/png;base64,AAAA";
const REMOTE = "/api/media/asset-1/thumb";

const render = (message: Message) => renderToStaticMarkup(
  <QueryClientProvider client={queryClient}>
    <UserMessage message={message} author={author} palette={null} isSelf isOutgoing
      streamState={{ isStreaming: false, startedAt: null }} />
  </QueryClientProvider>,
);
const base = { role: "user", content: "look", timestamp: Date.now() } as const;
const imgTags = (html: string) => html.match(/<button[^>]*>\s*<img[^>]*>/g) ?? [];

test("optimistic and uploaded image render the same element with the local src until the server copy decodes", () => {
  rememberLocalPreview("asset-1", LOCAL);
  const optimistic = render({ ...base, id: "m-img-1", animate: false, imageDataUrls: [LOCAL] } as Message);
  const uploaded = render({ ...base, id: "m-img-1", animate: false, attachments: [
    { assetId: "asset-1", kind: "image", mimeType: "image/png", width: 10, height: 10, urls: { original: "/o", thumb: REMOTE } },
  ] } as Message);
  assert.equal(imgTags(optimistic).length, 1);
  assert.equal(imgTags(uploaded).length, 1);
  assert.match(imgTags(optimistic)[0]!, new RegExp(`src="${LOCAL}"`));
  assert.match(imgTags(uploaded)[0]!, new RegExp(`src="${LOCAL}"`));
  forgetLocalPreview("asset-1");
  assert.match(render({ ...base, id: "m-img-2", animate: false, attachments: [
    { assetId: "asset-1", kind: "image", mimeType: "image/png", urls: { original: "/o", thumb: REMOTE } },
  ] } as Message), new RegExp(`src="${REMOTE}"`));
});

test("a remounted sent message does not replay its slide-in", () => {
  const msg = { ...base, id: "m-text-1" } as Message;
  assert.match(render(msg), /animate-slide-in-right/);
  assert.doesNotMatch(render(msg), /animate-slide-in-right/);
  assert.equal(claimEntryAnimation(undefined), true);
});

test("a sent image reserves its box from the first frame", () => {
  const url = "data:image/png;base64,sized";
  globalThis.Image = class { naturalWidth = 120; naturalHeight = 80; onload?: () => void; set src(_v: string) { this.onload?.(); } } as unknown as typeof Image;
  try {
    measureLocalImage(url);
    const html = render({ ...base, id: "m-img-sized", animate: false, imageDataUrls: [url] } as Message);
    assert.match(html, /width="120"/);
    assert.match(html, /height="80"/);
  } finally {
    delete (globalThis as { Image?: unknown }).Image;
  }
});
