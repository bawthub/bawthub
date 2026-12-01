import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { CliOauthFlow } from "./ProviderConnections";
import { providersApi } from "./useProviders";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("a failed CLI login start stays visible until the user cancels", async (t) => {
  t.mock.method(providersApi, "startCliLogin", async () => { throw new Error("claude CLI not installed"); });
  const { createRoot } = await import("react-dom/client");
  let cancels = 0;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<CliOauthFlow providerId="claude" onCancel={() => { cancels += 1; }} />));
  assert.equal(cancels, 0, "the flow must not unmount itself on error");
  assert.match(host.textContent ?? "", /claude CLI not installed/);
  const cancel = [...host.querySelectorAll("button")].find((b) => b.textContent === "Cancel");
  assert.ok(cancel);
  await act(async () => cancel.click());
  assert.equal(cancels, 1);
  await act(async () => root.unmount());
});
