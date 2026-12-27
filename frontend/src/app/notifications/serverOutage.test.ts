import assert from "node:assert/strict";
import test from "node:test";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { answersSoFar, enterServerOutage, isOutageStatus, isServerOutage, notePathHealthy, resetServerOutage } from "./serverOutage";

test("an outage raises one notice however many requests fail, and clears itself", () => {
  resetServerOutage();
  useNotificationStore.getState().clear();
  for (let i = 0; i < 5; i++) enterServerOutage(`/api/down/${i}`, true);
  assert.equal(isServerOutage(), true);
  assert.equal(useNotificationStore.getState().notifications.filter((n) => n.dedupeKey === "server-outage").length, 1);
  notePathHealthy("/api/tasks");
  assert.equal(isServerOutage(), true, "the web server was up all along");
  notePathHealthy("/api/chat/turn-logs", false);
  assert.equal(isServerOutage(), true, "the web server can refuse without llm-bawt");
  notePathHealthy("/api/down/3");
  assert.equal(isServerOutage(), false);
  resetServerOutage();
});

test("a failed path nothing asks for again doesn't keep the notice up", () => {
  resetServerOutage();
  const resyncs: string[] = [];
  const had = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { dispatchEvent: (event: Event) => { resyncs.push(event.type); return true; } } });
  try {
    enterServerOutage("/api/tasks/tasks/one"); // no answer at all
    notePathHealthy("/api/tasks/grid");
    assert.equal(isServerOutage(), false, "the web server answers again");
    enterServerOutage("/api/tasks/tasks/one", true); // llm-bawt down
    notePathHealthy("/api/chat/turn-logs");
    assert.equal(isServerOutage(), false, "llm-bawt answers again");
    assert.deepEqual(resyncs, [], "no refetch of everything while a path may still fail");
    enterServerOutage("/api/tasks/tasks/one");
    notePathHealthy("/api/tasks/tasks/one");
    assert.equal(resyncs.length, 1);
  } finally {
    if (had) Object.defineProperty(globalThis, "window", had); else delete (globalThis as { window?: unknown }).window;
    resetServerOutage();
  }
});

test("a failure reported after the server answered again raises no outage", () => {
  resetServerOutage();
  const live = () => useNotificationStore.getState().notifications.filter((n) => n.dedupeKey === "server-outage").length;
  useNotificationStore.getState().clear();

  let failedAt = answersSoFar();
  notePathHealthy("/api/chat");
  assert.equal(enterServerOutage("/api/bots", false, failedAt), false, "left to the caller");
  assert.equal(isServerOutage(), false);
  assert.equal(live(), 0);

  // The web server's answer says nothing about llm-bawt; a sent message does.
  failedAt = answersSoFar();
  notePathHealthy("/api/tasks");
  assert.equal(enterServerOutage("/api/bots", true, failedAt), true);
  assert.equal(isServerOutage(), true, "llm-bawt is still down");
  // A late report during a real outage changes nothing.
  assert.equal(enterServerOutage("/api/late", false, failedAt), true);
  assert.equal(live(), 1);
  notePathHealthy("/api/chat");
  assert.equal(isServerOutage(), false);
  assert.equal(live(), 0);
  resetServerOutage();
});

test("gateway and user-directory unavailability are outages; an app's own 503 error is not", () => {
  assert.equal(isOutageStatus(502), true);
  assert.equal(isOutageStatus(504), true);
  assert.equal(isOutageStatus(503, '{"error":"User directory unavailable","code":"user_directory_unavailable"}'), true);
  assert.equal(isOutageStatus(503, "<html>Service Unavailable</html>"), true);
  assert.equal(isOutageStatus(503, '{"error":"Backend unavailable","code":"backend_unavailable"}'), true);
  assert.equal(isOutageStatus(503, '{"error":"TTS backend down"}'), false);
  assert.equal(isOutageStatus(500, ""), false);
});
