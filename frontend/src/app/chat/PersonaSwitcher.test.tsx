import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import PersonaSwitcher from "./PersonaSwitcher";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: number) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a failed load shows only the error, not an empty persona list", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Personas unavailable" }, { status: 503 }));
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PersonaSwitcher
      selectedBot="fixture" botName="Fixture" isAgentBot={false} onClose={() => {}} onChanged={() => {}}
    />));
    await act(tick); await act(tick);
    const text = document.body.textContent!;
    assert.match(text, /Personas unavailable/);
    assert.doesNotMatch(text, /No personas yet|Loading personas/);
    assert.equal(document.querySelector('button[aria-label="Edit base prompt"]') === null, true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("opening and closing the prompt editor does not leave body scroll locked after the switcher closes", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/profile")) return Response.json({ slug: "fixture", system_prompt: "Base", prompt_override_id: null });
    if (url.endsWith("/personas")) return Response.json({ personas: [] });
    return Response.json({});
  };
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  document.body.style.overflow = "";
  try {
    await act(async () => root.render(<PersonaSwitcher
      selectedBot="fixture" botName="Fixture" isAgentBot={false} onClose={() => {}} onChanged={() => {}}
    />));
    await act(tick);
    assert.equal(document.body.style.overflow, "hidden");
    const edit = document.querySelector<HTMLButtonElement>('button[aria-label="Edit base prompt"]');
    assert.ok(edit);
    await act(async () => { edit.click(); await tick(); });
    const cancel = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Cancel");
    assert.ok(cancel, "editor Cancel button");
    await act(async () => { cancel.click(); await tick(); });
    assert.equal(document.body.style.overflow, "hidden");
    await act(async () => root.unmount());
    assert.equal(document.body.style.overflow, "");
  } finally {
    host.remove();
    globalThis.fetch = originalFetch;
  }
});
