import assert from "node:assert/strict";
import test from "node:test";
import { buildBusyDiagnostics, type BusyDiagnosticsInput } from "./busyDiagnostics";
import type { ActiveStream } from "../stream/streamTypes";

const bot = "diag-bot";

function input(overrides: Partial<BusyDiagnosticsInput> = {}): BusyDiagnosticsInput {
  return {
    botId: bot, sending: false, activeTurnsByBot: {}, turnCompletions: {},
    streams: {}, now: new Date("2026-11-19T12:00:00Z"), ...overrides,
  };
}

function stream(status: ActiveStream["status"], botId = bot): ActiveStream {
  return { botId, userId: "fixture-user", userMessageId: "user-1", assistantMessageId: "assistant-1",
    status, content: "secret text", reasoning: "" } as ActiveStream;
}

test("idle bot reports no busy source", () => {
  const d = buildBusyDiagnostics(input());
  assert.equal(d.busy, false);
  assert.deepEqual(d.activeTurnMarkers, []);
  assert.deepEqual(d.localStreams, []);
  assert.equal(d.capturedAt, "2026-11-19T12:00:00.000Z");
});

test("a running turn on record makes the bot busy and reports completion presence", () => {
  const d = buildBusyDiagnostics(input({
    activeTurnsByBot: { [bot]: ["t1", "t2"], other: ["t9"] },
    turnCompletions: { [`${bot}:t2`]: {} },
  }));
  assert.equal(d.busy, true);
  assert.deepEqual(d.activeTurnMarkers, [
    { turnId: "t1", completionRecorded: false },
    { turnId: "t2", completionRecorded: true },
  ]);
});

test("a streaming local stream makes the bot busy", () => {
  const d = buildBusyDiagnostics(input({ streams: { "user-1": stream("streaming") } }));
  assert.equal(d.busy, true);
});

test("admitting local stream is listed with key and phase but is not busy, never its text", () => {
  const d = buildBusyDiagnostics(input({ streams: { "user-1": stream("admitting"), x: stream("streaming", "other") } }));
  assert.equal(d.busy, false);
  assert.deepEqual(d.localStreams, [{ key: "user-1", status: "admitting", userMessageId: "user-1", sessionId: null }]);
  assert.ok(!JSON.stringify(d).includes("secret text"));
});

test("finished local stream is listed but not busy", () => {
  const d = buildBusyDiagnostics(input({ streams: { "user-1": stream("idle") } }));
  assert.equal(d.busy, false);
  assert.equal(d.localStreams[0].status, "idle");
});

test("a send in progress is reported beside busy, not as it", () => {
  const d = buildBusyDiagnostics(input({ sending: true }));
  assert.equal(d.sending, true);
  assert.equal(d.busy, false);
});
