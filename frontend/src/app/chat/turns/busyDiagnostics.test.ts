import assert from "node:assert/strict";
import test from "node:test";
import { buildBusyDiagnostics, type BusyDiagnosticsInput } from "./busyDiagnostics";
import type { ActiveStream } from "../stream/streamTypes";

const bot = "diag-bot";
const idle = { isLoading: false, isStreaming: false, pendingToolCalls: 0 };

function input(overrides: Partial<BusyDiagnosticsInput> = {}): BusyDiagnosticsInput {
  return {
    botId: bot, composer: idle, activeTurnsByBot: {}, turnCompletions: {},
    streams: {}, hydratedBotIds: new Set(), now: new Date("2026-11-19T12:00:00Z"), ...overrides,
  };
}

function stream(status: ActiveStream["status"], botId = bot): ActiveStream {
  return { botId, userId: "fixture-user", userMessageId: "user-1", assistantMessageId: "assistant-1",
    status, content: "secret text", reasoning: "" } as ActiveStream;
}

test("idle bot reports no busy source", () => {
  const d = buildBusyDiagnostics(input());
  assert.equal(d.stopShown, false);
  assert.equal(d.railBusy, false);
  assert.deepEqual(d.activeTurnMarkers, []);
  assert.deepEqual(d.localStreams, []);
  assert.equal(d.capturedAt, "2026-11-19T12:00:00.000Z");
});

test("server turn marker drives both indicators and reports completion presence", () => {
  const d = buildBusyDiagnostics(input({
    activeTurnsByBot: { [bot]: ["t1", "t2"], other: ["t9"] },
    turnCompletions: { [`${bot}:t2`]: {} },
  }));
  assert.equal(d.stopShown, true);
  assert.equal(d.railBusy, true);
  assert.deepEqual(d.activeTurnMarkers, [
    { turnId: "t1", completionRecorded: false },
    { turnId: "t2", completionRecorded: true },
  ]);
});

test("streaming local stream lights the rail", () => {
  const d = buildBusyDiagnostics(input({ streams: { "user-1": stream("streaming") } }));
  assert.equal(d.railBusy, true);
  assert.equal(d.stopShown, false);
});

test("admitting local stream is listed with key and phase but does not light the rail, never its text", () => {
  const d = buildBusyDiagnostics(input({ streams: { "user-1": stream("admitting"), x: stream("streaming", "other") } }));
  assert.equal(d.railBusy, false);
  assert.equal(d.stopShown, false);
  assert.deepEqual(d.localStreams, [{ key: "user-1", status: "admitting", userMessageId: "user-1", sessionId: null }]);
  assert.ok(!JSON.stringify(d).includes("secret text"));
});

test("finished local stream is listed but not busy", () => {
  const d = buildBusyDiagnostics(input({ streams: { "user-1": stream("idle") } }));
  assert.equal(d.railBusy, false);
  assert.equal(d.localStreams[0].status, "idle");
});

test("hydrated page-load snapshot affects only the rail", () => {
  const d = buildBusyDiagnostics(input({ hydratedBotIds: new Set([bot]) }));
  assert.equal(d.hydratedSnapshot, true);
  assert.equal(d.railBusy, true);
  assert.equal(d.stopShown, false);
});

test("composer loading, streaming and pending tools affect only Stop", () => {
  for (const composer of [{ ...idle, isLoading: true }, { ...idle, isStreaming: true }, { ...idle, pendingToolCalls: 2 }]) {
    const d = buildBusyDiagnostics(input({ composer }));
    assert.equal(d.stopShown, true);
    assert.equal(d.railBusy, false);
    assert.deepEqual(d.composer, composer);
  }
});
