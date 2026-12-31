import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import {
  attachSpeakerClaims,
  CHAT_VOICE_CONNECT_TIMEOUT_MS,
  openChatVoiceSocket,
  noteSentMessage,
  noteSentHere,
  noteUserInput,
  resetSpeakerClaimsForTests,
  wasSentHere,
} from "./speakerClaims";

type Frame = Record<string, unknown>;

function recorder() {
  const frames: Frame[] = [];
  return { frames, send: (frame: Frame) => { frames.push(frame); } };
}

const sentIds = (frames: Frame[]) =>
  frames.filter((f) => f.type === "sent").map((f) => f.message_id);

afterEach(() => {
  resetSpeakerClaimsForTests();
  mock.timers.reset();
});

describe("speaker claims (TASK-3276)", () => {
  it("claims a sent message on the bot's open socket only", () => {
    const sock = recorder();
    attachSpeakerClaims("dash", sock.send);
    noteSentMessage("dash", "m1");
    noteSentMessage("other", "m2");
    assert.deepEqual(sentIds(sock.frames), ["m1"]);
  });

  it("TASK-4930: leaves stopping older speech to the server, as a send can still be refused", () => {
    const sock = recorder();
    attachSpeakerClaims("dash", sock.send);
    noteSentMessage("dash", "m1");
    assert.deepEqual([...new Set(sock.frames.map((f) => f.type))].sort(), ["active", "sent"]);
  });

  it("replays recent claims and input when the socket reconnects", () => {
    noteSentMessage("dash", "m1");
    const sock = recorder();
    attachSpeakerClaims("dash", sock.send);
    assert.deepEqual(sentIds(sock.frames), ["m1"]);
    assert.ok(sock.frames.some((f) => f.type === "active"));
  });

  it("F073: every pane's socket carries this page's claims, whichever opened last", () => {
    const dash = recorder();
    const other = recorder();
    attachSpeakerClaims("dash", dash.send);
    const closeOther = attachSpeakerClaims("other", other.send);
    noteSentMessage("dash", "m1");
    assert.deepEqual(sentIds(dash.frames), ["m1"]);
    assert.deepEqual(sentIds(other.frames), []);
    assert.ok(other.frames.some((f) => f.type === "active"));
    closeOther();
    noteSentMessage("dash", "m2");
    assert.deepEqual(sentIds(dash.frames), ["m1", "m2"]);
  });

  it("reports input at most every few seconds", () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const sock = recorder();
    attachSpeakerClaims("dash", sock.send);
    noteUserInput();
    noteUserInput();
    assert.equal(sock.frames.length, 1);
    mock.timers.tick(6_000);
    noteUserInput();
    assert.equal(sock.frames.length, 2);
  });

  it("a stale socket's detach leaves the newer socket bound", () => {
    const first = recorder();
    const second = recorder();
    const detachFirst = attachSpeakerClaims("dash", first.send);
    attachSpeakerClaims("dash", second.send);
    detachFirst();
    noteSentMessage("dash", "m3");
    assert.deepEqual(sentIds(second.frames), ["m3"]);
    assert.deepEqual(sentIds(first.frames), []);
  });
});

describe("the window a message was sent from (TASK-4913)", () => {
  it("knows its own messages over a reload, and claims no voice for one added to a running turn", () => {
    const kept = new Map<string, string>();
    const real = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => { kept.set(key, value); },
    } });
    try {
      noteSentMessage("ada", "m1");
      noteSentHere("m2");
      const sock = recorder();
      attachSpeakerClaims("ada", sock.send);
      assert.deepEqual(sentIds(sock.frames), ["m1"]);
      resetSpeakerClaimsForTests();
      assert.deepEqual(["m1", "m2", "m3"].map(wasSentHere), [true, true, false]);
    } finally {
      if (real) Object.defineProperty(globalThis, "sessionStorage", real);
      else Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });
});

describe("chat voice socket connect timeout (TASK-3461)", () => {
  class FakeSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = 0;
    closed = false;
    constructor(public url: string) { super(); }
    send() {}
    close() { this.closed = true; this.readyState = 3; this.dispatchEvent(new Event("close")); }
  }

  it("closes a socket still connecting after the timeout, and leaves an open one alone", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const real = globalThis.WebSocket;
    const g = globalThis as { window?: unknown };
    const realWindow = g.window;
    g.window = new EventTarget();
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    try {
      const stuck = openChatVoiceSocket("wss://example.test", "dash", "u", "v", null) as unknown as FakeSocket;
      const opened = openChatVoiceSocket("wss://example.test", "dash", "u", "v", 1.2) as unknown as FakeSocket;
      assert.equal(new URL(opened.url).searchParams.get("bot_speed"), "1.2");
      assert.ok(!stuck.url.includes("bot_speed"), "blank follows the voice");
      opened.readyState = 1;
      opened.dispatchEvent(new Event("open"));
      mock.timers.tick(CHAT_VOICE_CONNECT_TIMEOUT_MS - 1);
      assert.equal(stuck.closed, false);
      mock.timers.tick(1);
      assert.equal(stuck.closed, true, "stuck socket closed so the owner redials");
      assert.equal(opened.closed, false);
    } finally {
      globalThis.WebSocket = real;
      g.window = realWindow;
    }
  });
});
