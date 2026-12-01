import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { before, test } from "node:test";
import { createOpusStartupBuffer, isOpusHeaderPage } from "./opusStartupBuffer";

// Exercise the actual bundled WASM encoder, not hand-invented Ogg headers.
const require = createRequire(import.meta.url);
interface Encoder {
  generateIdPage(): { page: Uint8Array };
  generateCommentPage(): { page: Uint8Array };
  encode(pcm: Float32Array[]): { page: Uint8Array }[];
  destroy(): void;
}
const { Module, OggOpusEncoder } = require("../../public/encoderWorker.min.js") as {
  Module: { calledRun?: boolean; onRuntimeInitialized?: () => void };
  OggOpusEncoder: new (config: Record<string, number>, module: unknown) => Encoder;
};
let pages: Uint8Array[];
before(async () => {
  if (!Module.calledRun) await new Promise<void>((resolve) => { Module.onRuntimeInitialized = resolve; });
  const encoder = new OggOpusEncoder({
    originalSampleRate: 48000, encoderSampleRate: 24000, numberOfChannels: 1,
    encoderFrameSize: 20, maxFramesPerPage: 2, bufferLength: 960,
  }, Module);
  try {
    pages = [encoder.generateIdPage().page, encoder.generateCommentPage().page];
    for (let i = 0; i < 8; i++) pages.push(...encoder.encode([new Float32Array(960)]).map((p) => p.page));
  } finally { encoder.destroy(); }
});

test("real encoder headers survive acquisition before session configuration", () => {
  const sent: Uint8Array[] = [];
  const input = createOpusStartupBuffer((p) => sent.push(p));
  assert.ok(pages.length > 2);
  for (const page of pages) input.push(page);
  assert.equal(sent.length, 0);
  input.start();
  assert.deepEqual(sent, pages);
  assert.equal(sent[0][5] & 2, 2, "server's first-page decoder guard must accept the stream");
  assert.ok(pages.slice(1).every((p) => !(p[5] & 2)), "later audio cannot repair a dropped BOS header");
  input.start();
  assert.equal(sent.length, pages.length, "activation never replays headers twice");
  input.push(pages[2]);
  assert.equal(sent.length, pages.length + 1);
});

test("both real header pages are metadata; real audio and malformed pages are not", () => {
  assert.equal(isOpusHeaderPage(pages[0]), true);
  assert.equal(isOpusHeaderPage(pages[1]), true);
  assert.equal(isOpusHeaderPage(pages[2]), false);
  assert.equal(isOpusHeaderPage(new Uint8Array()), false);
  assert.equal(isOpusHeaderPage(pages[0].slice(0, 30)), false);
});

test("buffer owns bytes and cancelled calls never replay into a new call", () => {
  const sent: Uint8Array[] = [];
  const old = createOpusStartupBuffer((p) => sent.push(p));
  const original = pages[0].slice();
  old.push(original);
  original.fill(0);
  old.start();
  assert.deepEqual(sent[0], pages[0]);
  old.stop();
  old.push(pages[2]);
  assert.throws(() => old.start(), /cancelled/);
  assert.equal(sent.length, 1);
  const next = createOpusStartupBuffer((p) => sent.push(p));
  next.push(pages[0]);
  next.start();
  assert.equal(sent.length, 2);
});

for (const bound of ["bytes", "pages"]) {
  test(`startup ${bound} overflow fails rather than sending a headerless stream`, () => {
    const sent: Uint8Array[] = [];
    const input = createOpusStartupBuffer((p) => sent.push(p));
    if (bound === "bytes") input.push(new Uint8Array(256 * 1024 + 1));
    else for (let i = 0; i < 513; i++) input.push(pages[0]);
    input.push(pages[2]);
    assert.throws(() => input.start(), /too long/);
    assert.equal(sent.length, 0);
  });
}
