import assert from "node:assert/strict";
import test from "node:test";
import { BufferAudio } from "./bufferAudio";

// Fake WebAudio: a context whose clock the test moves, and source nodes that
// record start/stop and can be ended on demand.
class FakeSource {
  static all: FakeSource[] = [];
  buffer: { duration: number } | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stopped = false;
  constructor() { FakeSource.all.push(this); }
  connect() {}
  disconnect() {}
  start(_when: number, offset: number) { this.startedAt = offset; }
  stop() { this.stopped = true; }
}
class FakeContext {
  static now = 0;
  state = "running";
  get currentTime() { return FakeContext.now; }
  destination = {};
  resume() { return Promise.resolve(); }
  createBufferSource() { return new FakeSource(); }
  decodeAudioData() { return Promise.resolve({ duration: 10 }); }
}
const g = globalThis as unknown as Record<string, unknown>;
g.AudioContext = FakeContext;
g.fetch = async (url: string) => ({ ok: url !== "/missing", arrayBuffer: async () => new ArrayBuffer(4) });

function record(el: BufferAudio): string[] {
  const seen: string[] = [];
  for (const t of ["play", "pause", "ended", "error", "loadedmetadata", "seeked"]) el.addEventListener(t, () => seen.push(t));
  return seen;
}

test("plays, pauses at the clock position and resumes from it", async () => {
  FakeContext.now = 0;
  const el = new BufferAudio();
  const seen = record(el);
  el.src = "/a";
  await el.play();
  assert.equal(el.paused, false);
  assert.equal(el.duration, 10);
  FakeContext.now = 3;
  assert.equal(el.currentTime, 3);
  el.pause();
  assert.equal(el.paused, true);
  assert.equal(el.currentTime, 3);
  assert.equal(FakeSource.all.at(-1)!.stopped, true);
  await el.play();
  assert.equal(FakeSource.all.at(-1)!.startedAt, 3);
  el.pause();
  assert.deepEqual(seen, ["loadedmetadata", "play", "pause", "play", "pause"]);
});

test("a natural end fires pause then ended and the next play restarts", async () => {
  FakeContext.now = 0;
  const el = new BufferAudio();
  const seen = record(el);
  el.src = "/a";
  await el.play();
  FakeSource.all.at(-1)!.onended!();
  assert.equal(el.paused, true);
  assert.equal(el.currentTime, 10);
  assert.deepEqual(seen.slice(-2), ["pause", "ended"]);
  await el.play();
  assert.equal(FakeSource.all.at(-1)!.startedAt, 0);
  el.pause();
});

test("a seek before playing sets the start position", async () => {
  const el = new BufferAudio();
  el.src = "/a";
  el.currentTime = 4;
  await el.play();
  assert.equal(FakeSource.all.at(-1)!.startedAt, 4);
  el.pause();
});

test("unloading stops sound and a failed load reports an error", async () => {
  const el = new BufferAudio();
  const seen = record(el);
  el.src = "/a";
  await el.play();
  const node = FakeSource.all.at(-1)!;
  el.removeAttribute("src");
  assert.equal(node.stopped, true);
  assert.equal(el.paused, true);
  assert.equal(el.getAttribute("src"), null);
  el.src = "/missing";
  await assert.rejects(el.play());
  assert.ok(seen.includes("error"));
});
