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

const START = "water the plants";

async function mount(t: TestContext, answer: () => Promise<Response>, saved?: string) {
  t.mock.method(globalThis, "fetch", answer);
  let writer!: PromptWriter;
  let text = "";
  let setText!: (text: string) => void;
  let settle!: (prompt: string) => void;
  function Box() {
    const [value, setValue] = useState(START);
    const [kept, setKept] = useState(saved === undefined ? undefined : { prompt: saved, settled: 1 });
    writer = usePromptWriter({ text: value, name: "Fern", onText: setValue, saved: kept });
    text = value;
    settle = (prompt) => { setValue(prompt); setKept((now) => ({ prompt, settled: (now?.settled ?? 0) + 1 })); };
    setText = setValue;
    return null;
  }
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Box />));
  t.after(() => act(async () => root.unmount()));
  return {
    get writer() { return writer; }, get text() { return text; },
    type: (value: string) => act(async () => setText(value)),
    /** Save the text as it is, or discard back to `prompt`. */
    settle: (prompt = text) => act(async () => settle(prompt)),
    change: async (request: string) => {
      let done = false;
      await act(async () => { done = await writer.change(request); });
      return done;
    },
    undo: () => act(async () => { await writer.undo(); }),
  };
}

const answers = (...prompts: string[]) => async () => Response.json({ prompt: prompts.shift() });

test("a failed write says why and leaves the description alone", async (t) => {
  const ui = await mount(t, async () => Response.json({ detail: "No model is connected" }, { status: 503 }));
  await act(async () => ui.writer.write());
  assert.deepEqual(ui.writer.failed, { job: "write", reason: "No model is connected." });
  assert.equal(ui.text, START);
  await ui.type("water the ferns");
  assert.equal(ui.writer.failed, null);
});

test("a cancelled write never replaces the text, even if its answer arrives", async (t) => {
  let answer!: (response: Response) => void;
  const ui = await mount(t, () => new Promise((resolve) => { answer = resolve; }));
  await act(async () => ui.writer.write());
  assert.equal(ui.writer.busy, "write");
  await act(async () => ui.writer.cancel());
  await act(async () => answer(Response.json({ prompt: "Too late." })));
  assert.equal(ui.writer.busy, null);
  assert.equal(ui.text, START);
});

test("text replaced from outside, as Discard does, ends the change under way", async (t) => {
  let answer!: (response: Response) => void;
  const ui = await mount(t, () => new Promise((resolve) => { answer = resolve; }));
  await act(async () => { void ui.writer.change("Be brief"); });
  assert.equal(ui.writer.busy, "change");
  await ui.type("water the ferns");
  await act(async () => answer(Response.json({ prompt: "Too late." })));
  assert.equal(ui.writer.busy, null);
  assert.equal(ui.text, "water the ferns");
});

test("Undo steps back through the write and each change, one at a time", async (t) => {
  const ui = await mount(t, answers("You water plants.", "You water plants daily.", "You water plants daily. Ask first."));
  await act(async () => ui.writer.write());
  assert.equal(await ui.change("Daily"), true);
  assert.equal(await ui.change("Ask first"), true);
  await ui.undo();
  assert.equal(ui.text, "You water plants daily.");
  await ui.undo();
  assert.equal(ui.text, "You water plants.");
  assert.equal(ui.writer.last, "write");
  await ui.undo();
  assert.equal(ui.text, START);
  assert.equal(ui.writer.last, null);
});

test("Undo keeps what was typed after the change", async (t) => {
  const ui = await mount(t, answers("water the plants daily"));
  await ui.change("Daily");
  await ui.type("Your name is Fern. water the plants daily");
  await ui.undo();
  assert.equal(ui.text, "Your name is Fern. water the plants");
});

test("a change that comes back the same is a failure, with nothing to undo", async (t) => {
  const ui = await mount(t, answers(START));
  assert.equal(await ui.change("Be nicer"), false);
  assert.equal(ui.writer.failed?.job, "change");
  assert.equal(ui.writer.last, null);
});

test("a change that lands on the saved wording can still be undone", async (t) => {
  const ui = await mount(t, answers(START), START);
  await ui.type(`${START} Ask Sam first.`);
  await ui.change("Remove the last sentence");
  assert.equal(ui.text, START);
  await ui.undo();
  assert.equal(ui.text, `${START} Ask Sam first.`);
});

test("changed away from the saved prompt and back, Undo goes through both", async (t) => {
  const ui = await mount(t, answers("water the plants daily", START), START);
  await ui.change("Daily");
  await ui.change("Not daily");
  assert.equal(ui.text, START);
  await ui.undo();
  assert.equal(ui.text, "water the plants daily");
  await ui.undo();
  assert.equal(ui.text, START);
  assert.equal(ui.writer.last, null);
});

test("Save and Discard leave nothing to undo", async (t) => {
  const ui = await mount(t, answers("water the plants daily", "water the plants weekly"), START);
  await ui.change("Daily");
  await ui.settle();
  assert.equal(ui.writer.last, null);
  await ui.change("Weekly");
  assert.equal(ui.writer.last, "change");
  await ui.settle("water the plants daily");
  assert.equal(ui.writer.last, null);
});
