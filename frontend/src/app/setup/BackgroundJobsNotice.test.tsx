import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BackgroundJobsNotice } from "./BackgroundJobsNotice";

test("local model option stays inside setup instead of linking to gated settings", () => {
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(BackgroundJobsNotice, { onAdded: noop, onSkip: noop, onUseLocal: noop }));
  assert.match(html, /<button type="button"[^>]*>or use a local model<\/button>/);
  assert.doesNotMatch(html, /href="\/settings/);
});

test("only a server-set background model counts as added", async () => {
  const { backgroundModelFrom } = await import("./BackgroundJobsNotice");
  assert.equal(backgroundModelFrom({ status: "connected", background_model: "acme/tiny-mini@keyed-chat" }), "acme/tiny-mini@keyed-chat");
  assert.equal(backgroundModelFrom({ status: "connected", background_model: null }), null);
  assert.equal(backgroundModelFrom({ status: "connected" }), null);
});

test("a saved key without a background model keeps the notice explaining it", () => {
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(BackgroundJobsNotice, { onAdded: noop, onSkip: noop, onUseLocal: noop, keySavedWithoutModel: true }));
  assert.match(html, /Key saved, but no small model could be set up/);
});

test("explains OpenRouter, links its key page and says what skipping costs", () => {
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(BackgroundJobsNotice, { onAdded: noop, onSkip: noop, onUseLocal: noop }));
  assert.match(html, /href="https:\/\/openrouter.ai\/keys" target="_blank"/);
  assert.match(html, /pay per use/);
  assert.match(html, /chat still works, but chats get no titles, no summaries and no recall/);
  assert.match(html, /free and runs on this computer/);
});
