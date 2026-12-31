import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { BotRecord } from "@/lib/useBots";

const window = new Window({ url: "http://localhost:3000/start" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("Set it up opens the Phone app page and sends nothing, at any width (TASK-4727)", async (t) => {
  const { createRoot } = await import("react-dom/client");
  const { default: PhoneOffer } = await import("./PhoneOffer");
  const { useSplitView } = await import("@/app/chat/useSplitView");
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const width of [390, 1440]) {
    window.happyDOM.setViewport({ width, height: 900 });
    useSplitView.setState({ pinnedBot: null });
    let path = "";
    const Where = () => { path = useLocation().pathname; return null; };
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(
      <MemoryRouter initialEntries={["/start"]}><PhoneOffer bot={{ slug: "jo", name: "Jo" } as BotRecord} declined={false} /><Where /></MemoryRouter>));
    await act(async () => [...host.querySelectorAll("button")].find((el) => el.textContent === "Set it up")!.click());
    assert.equal(path, "/settings/phone-app");
    assert.equal(useSplitView.getState().pinnedBot, null);
    await act(async () => root.unmount());
    host.remove();
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});
