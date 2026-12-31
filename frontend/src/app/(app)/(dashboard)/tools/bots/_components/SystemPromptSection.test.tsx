import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useRef, useState } from "react";
import { Window } from "happy-dom";
import { blankBotDraft } from "../_lib/createDraft";
import type { BotEditorForm } from "../_lib/types";
import { SystemPromptSection } from "./SystemPromptSection";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const PROMPT = "You look after a garden.";

async function mount(t: TestContext, answers: Response[], readOnly = false) {
  const asked: Array<{ text: string; change?: string; usage_bot_id?: string }> = [];
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(JSON.parse(String(init?.body)));
    return answers.shift()!;
  });
  let prompt = "";
  function Host() {
    const [form, setForm] = useState<BotEditorForm | null>({ ...blankBotDraft(), name: "Fern", system_prompt: PROMPT });
    const promptRef = useRef<HTMLTextAreaElement | null>(null);
    prompt = form!.system_prompt;
    return <SystemPromptSection slug="fern" form={form!} setForm={setForm} saved={{ prompt: PROMPT, settled: 1 }} readOnly={readOnly}
      promptPreview={false} setPromptPreview={() => {}} setPromptFullscreen={() => {}} promptRef={promptRef}
      revisions={[]} setRevisions={() => {}} revisionsOpen={false} setRevisionsOpen={() => {}}
      onSaveRevision={() => {}} onInsertSnippet={() => {}} />;
  }
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Host />));
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  const button = (name: string) => [...host.querySelectorAll("button")].find((node) => node.textContent === name);
  const request = () => host.querySelector<HTMLTextAreaElement>('textarea[placeholder^="Be stricter"]');
  return {
    host, asked, button, request, get prompt() { return prompt; },
    press: (name: string) => act(async () => {
      button(name)!.click();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }),
    ask: async (text: string) => {
      const box = request()!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
        box.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
      });
      await act(async () => {
        box.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }) as unknown as Event);
      });
    },
  };
}

test("an existing bot's prompt is refined in place, and Undo takes the changes back one at a time", async (t) => {
  const ui = await mount(t, [Response.json({ prompt: `${PROMPT} Be brief.` }), Response.json({ prompt: `${PROMPT} Be brief. Ask first.` })]);
  assert.ok(!ui.button("Write the prompt for me"));
  assert.ok(!ui.button("Undo"));
  await ui.press("Refine");
  assert.ok(document.activeElement === ui.request());
  await ui.ask("Be brief");
  assert.deepEqual(ui.asked[0], { text: PROMPT, change: "Be brief", usage_bot_id: "fern" });
  assert.equal(ui.request()!.value, "", "ready for the next change");
  assert.match(ui.host.textContent ?? "", /It's kept when you press Save\./);
  await ui.ask("Ask first");
  await ui.press("Undo");
  assert.equal(ui.prompt, `${PROMPT} Be brief.`);
  await ui.press("Undo");
  assert.equal(ui.prompt, PROMPT);
  assert.ok(!ui.button("Undo"));
  assert.ok(document.activeElement === ui.button("Refine"));
});

test("a failed change keeps the prompt and the request, and can be tried again", async (t) => {
  const ui = await mount(t, [Response.json({ detail: "The model is busy" }, { status: 503 }), Response.json({ prompt: `${PROMPT} Be brief.` })]);
  await ui.press("Refine");
  await ui.ask("Be brief");
  assert.match(ui.host.querySelector('[role="alert"]')?.textContent ?? "", /Couldn't change it: The model is busy\. Your prompt is the same as before\./);
  assert.equal(ui.prompt, PROMPT);
  assert.equal(ui.request()!.value, "Be brief");
  await ui.press("Change it");
  assert.equal(ui.prompt, `${PROMPT} Be brief.`);
  assert.ok(!ui.host.querySelector('[role="alert"]'));
});

test("a failed second change doesn't say it was made, and the first can still be undone", async (t) => {
  const ui = await mount(t, [Response.json({ prompt: `${PROMPT} Be brief.` }), Response.json({ detail: "The model is busy" }, { status: 503 })]);
  await ui.press("Refine");
  await ui.ask("Be brief");
  await ui.ask("Use Celsius");
  assert.doesNotMatch(ui.host.textContent ?? "", /Changed as you asked/);
  assert.match(ui.host.textContent ?? "", /Undo reverses the previous change\./);
  assert.equal(ui.request()!.value, "Use Celsius");
  await ui.press("Undo");
  assert.equal(ui.prompt, PROMPT);
});

test("someone who isn't an admin is told the instructions are kept from them, with nothing to edit or open", async (t) => {
  const ui = await mount(t, [], true);
  assert.equal(ui.host.textContent, "System PromptOnly an admin can see this bot's instructions.");
  assert.equal(ui.host.querySelectorAll("button, textarea").length, 0);
});
