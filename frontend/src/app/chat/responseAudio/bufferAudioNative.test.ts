import assert from "node:assert/strict";
import test from "node:test";

// TASK-4248: a saved reply played by the iPhone app, half a second behind the page's graph.
class FakeNode {
  static sources: FakeNode[] = [];
  static tap: FakeNode;
  epoch = 0;
  port = { onmessage: null as ((e: { data: object }) => void) | null, postMessage: (m: { epoch: number }) => { this.epoch = m.epoch; } };
  buffer: unknown = null;
  onended: (() => void) | null = null;
  startedAt = -1;
  target: unknown = null;
  constructor(_context?: unknown, name?: string) { if (name) FakeNode.tap = this; }
  connect(to: unknown) { this.target = to; return to; }
  disconnect() {}
  start(_when: number, offset: number) { this.startedAt = offset; }
  stop() {}
}
class FakeContext {
  static now = 0;
  static rate = 0;
  state = "suspended";
  destination = {};
  audioWorklet = { addModule: async () => {} };
  constructor(options?: { sampleRate: number }) { FakeContext.rate = options?.sampleRate ?? 0; }
  get currentTime() { return FakeContext.now; }
  async resume() { this.state = "running"; }
  async suspend() { this.state = "suspended"; }
  createBufferSource() { const node = new FakeNode(); FakeNode.sources.push(node); return node; }
  createMediaStreamDestination() { return {}; }
  async decodeAudioData() { return { duration: 10 }; }
}
const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.AudioContext = FakeContext;
g.AudioWorkletNode = FakeNode;
g.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) });
g.Capacitor = {
  nativePromise: async (_p: string, method: string) => (method === "info" ? { capabilities: ["speechOut"] } : undefined),
  addListener: () => ({ remove() {} }),
};

test("position, pause and end follow what is heard in the iPhone app", async () => {
  const { shellInfo } = await import("@/lib/nativeShell");
  const { BufferAudio, prefersBufferPlayback } = await import("./bufferAudio");
  assert.equal(prefersBufferPlayback(), false, "an older app keeps the audio element");
  await shellInfo();
  assert.equal(prefersBufferPlayback(), true);

  const el = new BufferAudio();
  el.src = "/a";
  await el.play();
  assert.equal(FakeContext.rate, 48_000);
  assert.ok(FakeNode.sources[0].target instanceof FakeNode, "plays into the tap, not the page's own output");
  FakeContext.now = 0.3;
  assert.equal(el.currentTime, 0);
  FakeContext.now = 3.5;
  assert.equal(el.currentTime, 3);
  el.pause();
  await el.play();
  assert.equal(FakeNode.sources[1].startedAt, 3, "goes on from what was heard");

  const { tap } = FakeNode;
  tap.port.onmessage!({ data: { pcm: new Int16Array(1920), sound: true, epoch: tap.epoch } });
  let ended = false;
  el.addEventListener("ended", () => { ended = true; });
  FakeNode.sources[1].onended!();
  assert.equal(ended, false, "the app is still playing the last of it");
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(ended, true);
  assert.equal(el.currentTime, 10);
});
