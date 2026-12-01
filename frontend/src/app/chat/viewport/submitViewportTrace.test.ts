import test from "node:test";
import assert from "node:assert/strict";
import { submitViewportTraceEnabled, ViewportTraceBuffer } from "./submitViewportTrace";

test("submit tracing requires explicit opt-in and a dev build", () => {
  assert.equal(submitViewportTraceEnabled("", true), false);
  assert.equal(submitViewportTraceEnabled("?viewportTrace=0", true), false);
  assert.equal(submitViewportTraceEnabled("?viewportTrace=1", false), false);
  assert.equal(submitViewportTraceEnabled("?viewportTrace=1", true), true);
});

test("trace skips unchanged frames but retains event timing and geometry changes", () => {
  const buffer = new ViewportTraceBuffer();
  buffer.record(0, ["submit"], { scrollTop: 100, focused: true });
  buffer.record(16, [], { scrollTop: 100, focused: true });
  buffer.record(32, ["blur"], { scrollTop: 100, focused: true });
  buffer.record(48.3, [], { scrollTop: 125, focused: false });
  assert.deepEqual(buffer.samples.map(sample => sample.ms), [0, 32, 48]);
  assert.deepEqual(buffer.samples[1].events, ["blur"]);
});

test("capture is bounded even when geometry changes every frame", () => {
  const buffer = new ViewportTraceBuffer(2);
  for (let i = 0; i < 10; i++) buffer.record(i, [], { scrollTop: i });
  assert.equal(buffer.samples.length, 2);
  assert.equal(buffer.dropped, 8);
});

test("captured samples cannot be mutated by subsequent measurements", () => {
  const buffer = new ViewportTraceBuffer();
  const geometry = { scrollTop: 12 };
  const events = ["submit"];
  buffer.record(0, events, geometry);
  geometry.scrollTop = 42;
  events.push("blur");
  assert.deepEqual(buffer.samples[0], { ms: 0, events: ["submit"], geometry: { scrollTop: 12 } });
});
