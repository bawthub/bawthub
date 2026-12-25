import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const browser = new Window({ url: "https://example.test/" });
class FakeEventSource {
  static CONNECTING = 0; static OPEN = 1; static CLOSED = 2;
  static all: FakeEventSource[] = [];
  readyState = FakeEventSource.CONNECTING;
  onerror: ((err: Event) => void) | null = null;
  constructor(readonly url: string) { FakeEventSource.all.push(this); }
  addEventListener() {}
  close() { this.readyState = FakeEventSource.CLOSED; }
}
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  location: { configurable: true, value: browser.location },
  CustomEvent: { configurable: true, value: browser.CustomEvent },
  EventSource: { configurable: true, value: FakeEventSource },
  sessionStorage: { configurable: true, value: browser.sessionStorage },
  localStorage: { configurable: true, value: browser.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("a re-mounted stream keeps its open connection and still reconnects when it drops", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { createRoot } = await import("react-dom/client");
  const { useUnifiedEventStream } = await import("./useUnifiedEventStream");
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  function Stream() {
    useUnifiedEventStream({ botIds: ["bot-a"], userId: "viewer", enabled: true });
    return null;
  }
  const mount = async () => {
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Stream />));
    return () => act(async () => root.unmount());
  };

  const unmountFirst = await mount();
  const first = FakeEventSource.all.at(-1)!;
  first.readyState = FakeEventSource.OPEN;
  await unmountFirst();

  const connections = FakeEventSource.all.length;
  const unmountSecond = await mount();
  assert.equal(FakeEventSource.all.length, connections, "the open connection is reused");

  first.onerror!({} as Event);
  t.mock.timers.tick(1_000);
  assert.equal(FakeEventSource.all.length, connections + 1, "a dropped connection is replaced");
  await unmountSecond();
});
