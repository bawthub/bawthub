import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { type PromptWriter, usePromptWriter } from "./usePromptWriter";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

async function mount(t: TestContext, answer: () => Promise<Response>) {
  t.mock.method(globalThis, "fetch", answer);
  let writer!: PromptWriter;
  let text = "";
  function Box() {
    const [value, setValue] = useState("water the plants");
    writer = usePromptWriter({ text: value, name: "Fern", onText: setValue });
    text = value;
    return null;
  }
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Box />));
  t.after(() => act(async () => root.unmount()));
  return { get writer() { return writer; }, get text() { return text; } };
}

test("a failed write says why and leaves the description alone", async (t) => {
  const ui = await mount(t, async () => Response.json({ detail: "No model is connected" }, { status: 503 }));
  await act(async () => ui.writer.write());
  assert.deepEqual(ui.writer.state, { kind: "failed", reason: "No model is connected." });
  assert.equal(ui.text, "water the plants");
  await act(async () => ui.writer.edited("water the ferns"));
  assert.equal(ui.writer.state.kind, "idle");
});

test("a cancelled write never replaces the text, even if its answer arrives", async (t) => {
  let answer!: (response: Response) => void;
  const ui = await mount(t, () => new Promise((resolve) => { answer = resolve; }));
  await act(async () => ui.writer.write());
  assert.equal(ui.writer.state.kind, "writing");
  await act(async () => ui.writer.cancel());
  await act(async () => answer(Response.json({ prompt: "Too late." })));
  assert.equal(ui.writer.state.kind, "idle");
  assert.equal(ui.text, "water the plants");
});
