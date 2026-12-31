import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MediaGeneration } from "../_lib/mediaApi";
import GenerationCard, { mediaAspect } from "./GenerationCard";

const gen = {
  id: "gen_1", prompt: "A human talking", provider: "local-video", model: "wan2.2-ti2v-5b",
  media_type: "video", status: "completed", progress: 100, aspect_ratio: "16:9", duration: 5,
  outputs: [{ width: 832, height: 480 }],
} as unknown as MediaGeneration;

const noop = () => {};
const props = {
  fallbackDuration: 5, confirmingDelete: false, onOpen: noop, onUsePrompt: noop, onAskDelete: noop,
  onConfirmDelete: noop, onCancelDelete: noop, onRerun: noop, rerunDisabled: false, rerunning: false,
};

test("tile size comes from the real output, then the requested ratio", () => {
  assert.equal(mediaAspect(gen), "832 / 480");
  assert.equal(mediaAspect({ outputs: [], aspect_ratio: "9:16" }), "9 / 16");
  assert.equal(mediaAspect({ outputs: [] }), "1 / 1");
});

test("prompt and actions sit below the media box, never over it", () => {
  for (const status of ["completed", "processing"]) {
    const html = renderToStaticMarkup(<GenerationCard {...props} gen={{ ...gen, status, outputs: status === "completed" ? gen.outputs : [] } as MediaGeneration} />);
    const media = html.indexOf("aspect-ratio");
    const caption = html.indexOf(">A human talking<");
    const actions = html.indexOf('aria-label="Delete"');
    assert.ok(media >= 0 && caption > media && actions > caption, status);
    assert.ok(!/absolute[^"]*bottom-0/.test(html), "no overlay caption");
  }
});

test("a picture made in chat is removed from the page, not deleted", () => {
  for (const confirmingDelete of [false, true]) {
    const html = (made_in_chat: boolean) => renderToStaticMarkup(
      <GenerationCard {...props} confirmingDelete={confirmingDelete} gen={{ ...gen, made_in_chat }} />);
    assert.ok(html(true).includes("Remove from this page") && !html(true).includes("Delete"));
    assert.ok(html(false).includes("Delete") && !html(false).includes("Remove from this page"));
  }
});

test("someone else's picture has no Delete when the server would refuse it", () => {
  const html = (can_delete?: boolean) => renderToStaticMarkup(<GenerationCard {...props} gen={{ ...gen, can_delete }} />);
  assert.ok(!html(false).includes("Delete"));
  assert.ok(html(true).includes("Delete") && html().includes("Delete"));
});
