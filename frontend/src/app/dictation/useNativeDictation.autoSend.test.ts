import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { FakeField } from "./fakeField.testing";
import type { DictationEvent } from "./useNativeDictation";

let emit: (e: DictationEvent) => void = () => {};
const calls: [string, Record<string, unknown> | undefined][] = [];
mock.module("@/lib/nativeShell", { namedExports: {
  onShellEvent: (_name: string, handler: typeof emit) => { emit = handler; return () => { emit = () => {}; }; },
  shellCall: async (name: string, args?: Record<string, unknown>) => { calls.push([name, args]); },
} });
mock.module("../useBackendServerUrl", { namedExports: {
  useBackendServerUrl: () => "https://dictation.test",
  toWsUrl: (url: string) => url.replace(/^http/, "ws"),
} });
mock.module("@/lib/notifications/notify", { namedExports: { notify: { error: () => {} } } });
let useNativeDictation: typeof import("./useNativeDictation").useNativeDictation;
before(async () => { ({ useNativeDictation } = await import("./useNativeDictation")); });

function dictate(draft = "") {
  calls.length = 0;
  let sent = 0;
  let api!: ReturnType<typeof useNativeDictation>;
  const field = new FakeField(draft).asField;
  function Capture() { api = useNativeDictation({ current: field }, undefined, () => { sent++; }); return null; }
  renderToString(createElement(Capture));
  api.toggle();
  emit({ state: "listening", text: "move the" });
  emit({ state: "listening", text: "move the panel." });
  return { api, field, sent: () => sent };
}
const heard = () => {
  emit({ state: "listening", text: "move the panel.", checking: true });
  emit({ state: "listening", text: "Move the panel.", reviewSeconds: 0.05 });
};
const done = () => emit({ state: "final", text: "Move the panel.", send: true });
const reviewTime = () => new Promise((resolve) => setTimeout(resolve, 80));
const microtasks = () => new Promise<void>((resolve) => setImmediate(resolve));

test("the phone app's dictation sends the final wording by itself", async () => {
  const { field, sent } = dictate();
  assert.match(String(calls[0][1]?.url), /format=pcm16&auto=1/);
  heard();
  await microtasks();
  assert.equal(field.value, "Move the panel.");
  assert.deepEqual(calls.map(([name]) => name), ["dictateStart"], "our own writing is not an edit");
  assert.equal(sent(), 0);
  done();
  assert.equal(sent(), 0, "a final right behind the review waits for the countdown");
  await reviewTime();
  assert.equal(sent(), 1);
});

test("the phone app's dictation counts as running until its last words are in (TASK-5039)", async () => {
  const { isDictationRunning } = await import("./dictationActivity");
  assert.equal(isDictationRunning(), false);
  const { api } = dictate();
  assert.equal(isDictationRunning(), true);
  api.stop();
  assert.equal(isDictationRunning(), true, "still finishing");
  emit({ state: "final", text: "Move the panel." });
  assert.equal(isDictationRunning(), false);
  api.toggle();
  emit({ state: "error", error: "failed" });
  assert.equal(isDictationRunning(), false, "a failure ends it too");
});

test("a review that never reached the phone's screen sends nothing", async () => {
  const { sent } = dictate();
  done();
  await reviewTime();
  assert.equal(sent(), 0);
});

for (const how of ["typing", "a stop", "a swapped draft"]) {
  test(`${how} keeps the phone app's words as a draft`, async () => {
    const { api, field, sent } = dictate();
    heard();
    await microtasks();
    if (how === "a stop") api.stop();
    else field.value += " now";
    if (how === "typing") field.dispatchEvent(new Event("input"));
    await microtasks();
    assert.equal(calls.some(([name]) => name === "dictateStop"), how !== "a swapped draft");
    done();
    await reviewTime();
    assert.equal(sent(), 0);
  });
  test(`${how} still works once the phone app is done`, async () => {
    const { api, field, sent } = dictate();
    heard();
    await microtasks();
    done();
    if (how === "a stop") api.stop();
    else field.value += " now";
    if (how === "typing") field.dispatchEvent(new Event("input"));
    await reviewTime();
    assert.equal(sent(), 0);
    api.toggle();
    assert.equal(calls.filter(([name]) => name === "dictateStart").length, 2, "the mic is free again");
  });
}

test("a draft that was already there is the user's to send in the phone app too", () => {
  const { sent } = dictate("Half a thought");
  assert.doesNotMatch(String(calls[0][1]?.url), /auto/);
  done();
  assert.equal(sent(), 0);
});

for (const send of [false, true]) {
  test(`the phone app: a deleted sentence stays deleted ${send ? "when sent while dictating" : "after the mic is stopped"} (TASK-5034)`, async () => {
    const { api, field } = dictate("Note:");
    assert.equal(field.value, "Note: move the panel.");
    (field as unknown as FakeField).edit(" move the panel.");
    emit({ state: "listening", text: "move the panel. Then" });
    assert.equal(field.value, "Note:", "nothing is written under the user's hands");
    const waits: Promise<void>[] = [];
    if (send) field.dispatchEvent(new CustomEvent("bawthub:composer-submit", { detail: { waitFor: (p: Promise<void>) => waits.push(p) } }));
    else api.stop();
    emit({ state: "listening", text: "move the panel. Then stop." });
    emit({ state: "final", text: "Move the panel, then stop." });
    await Promise.all(waits);
    assert.equal(field.value, "Note: Then stop.");
  });
}

test("the phone app: a dropped connection doesn't undo the final wording", () => {
  const { field } = dictate();
  heard();
  emit({ state: "listening", text: "move the panel." });
  emit({ state: "listening", text: "move the panel. Now" });
  assert.equal(field.value, "Move the panel. Now");
  emit({ state: "final", text: "move the panel. Now" });
  assert.equal(field.value, "Move the panel. Now");
});
