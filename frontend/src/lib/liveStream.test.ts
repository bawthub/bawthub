import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { openLiveStream } from "./liveStream";

class Source {
  static all: Source[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  listeners = new Map<string, (event: unknown) => void>();
  constructor(readonly url: string) { Source.all.push(this); }
  addEventListener(type: string, listener: (event: unknown) => void) { this.listeners.set(type, listener); }
  close() { this.readyState = 2; }
}
class Socket {
  static all: Socket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  readonly url: string;
  constructor(url: URL) { this.url = String(url); Socket.all.push(this); }
  close() { this.closed = true; }
}

const names = ["EventSource", "WebSocket", "location"] as const;
const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
const page = (href: string) => Object.defineProperty(globalThis, "location", { configurable: true, value: new URL(href) });

beforeEach(() => {
  Source.all = [];
  Socket.all = [];
  Object.defineProperty(globalThis, "EventSource", { configurable: true, value: Source });
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: Socket });
  mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
  names.forEach((name, i) => {
    const original = originals[i];
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
});

function protocol(nextHopProtocol: string) {
  mock.method(performance, "getEntriesByType", () => [{ nextHopProtocol }]);
}

// First: once a socket has opened, the page never falls back.
test("where sockets are refused, the EventSource carries the stream and its errors once each", () => {
  page("http://app.example.test/");
  const stream = openLiveStream("/api/events");
  const heard: string[] = [];
  stream.addEventListener("work", (event) => { heard.push(event.data); });
  stream.addEventListener("error", () => { heard.push("error"); });
  // Refused by silence: nothing answers, so the dial is given up.
  mock.timers.tick(9_999);
  assert.equal(Socket.all[0].closed, false);
  mock.timers.tick(1);
  assert.equal(Socket.all[0].closed, true);
  Socket.all[0].onclose!();
  const [source] = Source.all;
  source.onopen!();
  assert.equal(stream.readyState, 1);
  source.listeners.get("work")!({ data: "one" });
  source.readyState = 2;
  source.onerror!({});
  assert.equal(source.listeners.has("error"), false);
  assert.deepEqual([heard, stream.readyState], [["one", "error"], 2]);
});

test("HTTP/2 keeps the EventSource; HTTP/1.1 reads over a socket, on http and https", () => {
  page("https://app.example.test/chat");
  protocol("h2");
  openLiveStream("/api/events?a=1");
  assert.equal(Source.all.length, 1);
  protocol("http/1.1");
  openLiveStream("/api/events?a=1");
  page("http://app.example.test:3000/chat");
  openLiveStream("/api/events?a=1");
  assert.deepEqual(Socket.all.map((s) => s.url), [
    "wss://app.example.test/api/events?a=1", "ws://app.example.test:3000/api/events?a=1",
  ]);
  assert.equal(Source.all.length, 1);
});

test("events arrive whole however the text is cut, and stop after close", () => {
  page("http://app.example.test/");
  const stream = openLiveStream("/api/events");
  const heard: string[] = [];
  stream.addEventListener("work", (event) => { heard.push(event.data); });
  const [socket] = Socket.all;
  socket.onopen!();
  assert.equal(stream.readyState, 1);
  mock.timers.tick(10_000);
  assert.equal(socket.closed, false);
  socket.onmessage!({ data: ": keepalive\n\nevent: work\nda" });
  socket.onmessage!({ data: "ta: one\n" });
  socket.onmessage!({ data: "\nevent: other\ndata: x\n\nevent: work\ndata: two\n\n" });
  assert.deepEqual(heard, ["one", "two"]);
  stream.close();
  socket.onmessage!({ data: "event: work\ndata: three\n\n" });
  socket.onclose!();
  mock.timers.tick(10_000);
  assert.deepEqual([heard.length, socket.closed, stream.readyState, Socket.all.length], [2, true, 2, 1]);
});

test("a dropped socket reports the error and redials, unless the listener closed the stream", () => {
  page("http://app.example.test/");
  const stream = openLiveStream("/api/events");
  let errors = 0;
  stream.addEventListener("error", () => { errors += 1; });
  Socket.all[0].onopen!();
  Socket.all[0].onclose!();
  assert.deepEqual([errors, stream.readyState], [1, 0]);
  mock.timers.tick(3_000);
  // The server is still down: dial again, never an EventSource.
  Socket.all[1].onclose!();
  mock.timers.tick(3_000);
  assert.deepEqual([errors, Socket.all.length, Source.all.length], [2, 3, 0]);
  stream.onerror = () => stream.close();
  Socket.all[2].onopen!();
  Socket.all[2].onclose!();
  mock.timers.tick(10_000);
  assert.equal(Socket.all.length, 3);
});
