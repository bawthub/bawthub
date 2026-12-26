import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static nextStart: ReturnType<typeof deferred> | null = null;
  static nextStop: ReturnType<typeof deferred> | null = null;
  startGate = FakeRecorder.nextStart;
  stopGate = FakeRecorder.nextStop;
  recording = false;
  closeCalls = 0;
  track = { stopped: false, stop: () => { this.track.stopped = true; } };
  stream?: { getTracks: () => { stopped: boolean; stop: () => void }[] };
  ondataavailable: (chunk: Uint8Array) => void = () => {};
  constructor() {
    FakeRecorder.instances.push(this);
    FakeRecorder.nextStart = FakeRecorder.nextStop = null;
  }
  async start() {
    await this.startGate?.promise;
    this.stream = { getTracks: () => [this.track] };
    this.recording = true;
  }
  async stop() {
    // Match opus-recorder: stop while loading does nothing.
    if (!this.recording) return;
    this.recording = false;
    this.track.stop();
    await this.stopGate?.promise;
    this.ondataavailable(new Uint8Array([42]));
  }
  async close() { this.closeCalls++; this.track.stop(); }
}

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: unknown[] = [];
  constructor() { FakeSocket.instances.push(this); }
  send(data: unknown) { this.sent.push(data); }
  close() { this.readyState = 3; }
  frame(type: string) { this.onmessage?.({ data: JSON.stringify({ type }) }); }
}

mock.module("opus-recorder", { defaultExport: FakeRecorder });
mock.module("../useBackendServerUrl", { namedExports: {
  useBackendServerUrl: () => "https://dictation.test",
  toWsUrl: (url: string) => url.replace(/^http/, "ws"),
} });
const errors: string[] = [];
mock.module("@/lib/notifications/notify", { namedExports: { notify: { error: (message: string) => errors.push(message) } } });
Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: FakeSocket });
Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: class {
  sampleRate = 48000;
  async close() {}
} });
let useDictation: typeof import("./useDictation").useDictation;
let COMPOSER_SUBMIT_EVENT!: string;
before(async () => { ({ useDictation, COMPOSER_SUBMIT_EVENT } = await import("./useDictation")); });

function setup() {
  errors.length = 0;
  let api!: ReturnType<typeof useDictation>;
  const target = new EventTarget();
  const field = Object.assign(target, {
    value: "", selectionEnd: 0, disabled: false, readOnly: false, isConnected: true,
    setRangeText(text: string, start: number, end: number) {
      field.value = field.value.slice(0, start) + text + field.value.slice(end);
    },
    setSelectionRange() {},
  }) as unknown as HTMLTextAreaElement;
  function Capture() { api = useDictation({ current: field }); return null; }
  renderToString(createElement(Capture));
  lastField = field;
  return api;
}
let lastField!: HTMLTextAreaElement;
const currentRecorder = () => FakeRecorder.instances.at(-1)!;
const currentSocket = () => FakeSocket.instances.at(-1)!;

test("repeated dictation closes each recorder and drains final audio before STT stop", async () => {
  const api = setup();
  for (let cycle = 0; cycle < 3; cycle++) {
    const drain = deferred();
    FakeRecorder.nextStop = drain;
    api.toggle();
    const recorder = currentRecorder();
    const ws = currentSocket();
    await settle();
    ws.frame("ready");
    api.stop();
    await settle();
    assert.deepEqual(ws.sent, [], "STT must not flush before encoder tail");
    drain.resolve();
    await settle();
    assert.deepEqual(ws.sent, [new Uint8Array([42]), JSON.stringify({ type: "stop" })]);
    ws.frame("done");
    await settle();
    assert.equal(recorder.track.stopped, true);
    assert.equal(recorder.closeCalls, 1, "stop alone leaks the recorder AudioContext");
    assert.equal(ws.readyState, 3);
  }
  assert.deepEqual(errors, []);
});

test("late startup failure and stale socket events cannot close the next recording", async () => {
  const api = setup();
  const permission = deferred();
  FakeRecorder.nextStart = permission;
  api.toggle();
  const oldRecorder = currentRecorder();
  const oldSocket = currentSocket();
  const staleMessage = oldSocket.onmessage!;
  const staleClose = oldSocket.onclose!;
  oldSocket.frame("done");
  api.toggle();
  const newRecorder = currentRecorder();
  const newSocket = currentSocket();
  permission.reject(new Error("Old microphone request failed"));
  await settle();
  staleMessage({ data: JSON.stringify({ type: "done" }) });
  staleClose();
  assert.equal(newSocket.readyState, FakeSocket.OPEN);
  assert.equal(newRecorder.closeCalls, 0);
  assert.equal(oldRecorder.closeCalls, 1);
  assert.deepEqual(errors, []);
  newSocket.frame("done");
  await settle();
});

test("stop during permission acquisition releases the stream that arrives later", async () => {
  const api = setup();
  const permission = deferred();
  FakeRecorder.nextStart = permission;
  api.toggle();
  const recorder = currentRecorder();
  const ws = currentSocket();
  api.stop();
  ws.frame("done");
  await settle();
  assert.equal(recorder.closeCalls, 0, "wait for acquisition before disposal");
  permission.resolve();
  await settle();
  assert.equal(recorder.track.stopped, true);
  assert.equal(recorder.closeCalls, 1);
  assert.deepEqual(ws.sent, [], "cancelled session must not send late audio");
});

test("startup rejection releases the recorder and allows another attempt", async () => {
  const api = setup();
  const permission = deferred();
  FakeRecorder.nextStart = permission;
  api.toggle();
  const recorder = currentRecorder();
  permission.reject(new DOMException("Permission denied", "NotAllowedError"));
  await settle();
  assert.equal(recorder.closeCalls, 1);
  assert.deepEqual(errors, ["Dictation: microphone permission denied"]);
  api.toggle();
  assert.notEqual(currentRecorder(), recorder);
  currentSocket().frame("done");
  await settle();
});

test("sending the draft ends dictation so late words don't refill the composer", async () => {
  const api = setup();
  api.toggle();
  const recorder = currentRecorder();
  const ws = currentSocket();
  await settle();
  ws.frame("ready");
  ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "hello" }) });
  assert.equal(lastField.value, "hello");
  // Composer send: clears the draft and announces the submit.
  lastField.value = "";
  lastField.dispatchEvent(new Event(COMPOSER_SUBMIT_EVENT));
  ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "world" }) });
  await settle();
  assert.equal(lastField.value, "", "a late word must not land in the sent composer");
  assert.equal(ws.readyState, 3);
  assert.equal(recorder.closeCalls, 1);
  assert.deepEqual(errors, []);
});

test("the cleaned wording replaces the raw words unless the caller edited them", async () => {
  for (const edited of [false, true]) {
    const api = setup();
    api.toggle();
    const ws = currentSocket();
    await settle();
    ws.frame("ready");
    ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "turn" }) });
    ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "of" }) });
    if (edited) lastField.value += "!";
    ws.onmessage?.({ data: JSON.stringify({ type: "done", text: "Turn off." }) });
    await settle();
    assert.equal(lastField.value, edited ? "turn of!" : "Turn off.");
  }
});

test("an edit between dictated words keeps the raw words", async () => {
  const api = setup();
  api.toggle();
  const ws = currentSocket();
  await settle();
  ws.frame("ready");
  ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "turn" }) });
  lastField.value = "TURN";
  ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "of" }) });
  ws.onmessage?.({ data: JSON.stringify({ type: "done", text: "Turn off." }) });
  await settle();
  assert.equal(lastField.value, "TURN of");
});

test("the live guess shows after the heard words and is replaced, never kept (TASK-3527)", async () => {
  const api = setup();
  api.toggle();
  const ws = currentSocket();
  await settle();
  ws.frame("ready");
  const frame = (type: string, text: string) => ws.onmessage?.({ data: JSON.stringify({ type, text }) });
  frame("partial", "turn of");
  assert.equal(lastField.value, "turn of");
  frame("partial", "turn off the");
  assert.equal(lastField.value, "turn off the");
  frame("partial", "");
  frame("word", "turn");
  frame("word", "off");
  frame("partial", "the light");
  assert.equal(lastField.value, "turn off the light");
  frame("word", "the");
  assert.equal(lastField.value, "turn off the", "a heard word replaces the guess");
  frame("partial", "lights");
  ws.onmessage?.({ data: JSON.stringify({ type: "done" }) });
  await settle();
  assert.equal(lastField.value, "turn off the", "the guess goes when dictation ends");
});

function submitAndWait(field: HTMLTextAreaElement): Promise<void>[] {
  const waits: Promise<void>[] = [];
  field.dispatchEvent(new CustomEvent(COMPOSER_SUBMIT_EVENT, { detail: { waitFor: (p: Promise<void>) => waits.push(p) } }));
  return waits;
}

test("a send that can wait gets the last words and the final re-read first (TASK-3252)", async () => {
  const api = setup();
  api.toggle();
  const ws = currentSocket();
  await settle();
  ws.frame("ready");
  ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "ask" }) });
  ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "babel" }) });
  const waits = submitAndWait(lastField);
  assert.equal(waits.length, 1);
  // A second Enter during the wait shares the same flush.
  assert.equal(submitAndWait(lastField)[0], waits[0]);
  let sent = false;
  void waits[0].then(() => { sent = true; });
  await settle();
  assert.equal(ws.sent.at(-1), JSON.stringify({ type: "stop" }), "the send stops like the mic button");
  ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "now" }) });
  assert.equal(sent, false);
  ws.onmessage?.({ data: JSON.stringify({ type: "done", text: "Ask Fable now." }) });
  await settle();
  assert.equal(sent, true);
  assert.equal(lastField.value, "Ask Fable now.");
  assert.equal(ws.readyState, 3);
});

test("a send waiting on dictation goes with the live text after the bound (TASK-3252)", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { SEND_FLUSH_MS } = await import("./useDictation");
    const api = setup();
    api.toggle();
    const ws = currentSocket();
    await settle();
    ws.frame("ready");
    ws.onmessage?.({ data: JSON.stringify({ type: "word", text: "hello" }) });
    let sent = false;
    void submitAndWait(lastField)[0].then(() => { sent = true; });
    await settle();
    mock.timers.tick(SEND_FLUSH_MS - 1);
    await settle();
    assert.equal(sent, false);
    mock.timers.tick(1);
    await settle();
    assert.equal(sent, true);
    assert.equal(ws.readyState, 3);
    ws.onmessage?.({ data: JSON.stringify({ type: "done", text: "Hello there." }) });
    assert.equal(lastField.value, "hello", "nothing lands after the send went");
  } finally {
    mock.timers.reset();
  }
});
