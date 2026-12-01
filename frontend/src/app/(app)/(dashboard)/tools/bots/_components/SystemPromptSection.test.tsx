import assert from "node:assert/strict";
import test from "node:test";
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
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("Bot creation: description has a visible label and hint beside the prompt and edits independently", async () => {
  let current!: BotEditorForm;
  function Editor() {
    const [form, setForm] = useState<BotEditorForm | null>({
      ...blankBotDraft(), description: "They check the details.", system_prompt: "Keep the prompt.",
    });
    const promptRef = useRef<HTMLTextAreaElement>(null);
    assert.ok(form);
    current = form;
    return <SystemPromptSection form={form} setForm={setForm} promptPreview={false}
      setPromptPreview={() => {}} setPromptFullscreen={() => {}} promptRef={promptRef}
      onInsertSnippet={() => {}} onSaveRevision={() => {}} revisions={[]} setRevisions={() => {}}
      revisionsOpen={false} setRevisionsOpen={() => {}} draftMode />;
  }
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Editor />));
    const label = [...host.querySelectorAll("label")].find((node) => node.textContent === "Description");
    assert.ok(label);
    const field = host.querySelector<HTMLTextAreaElement>(`[id="${label.htmlFor}"]`);
    assert.ok(field);
    assert.equal(field.value, "They check the details.");
    assert.equal(field.getAttribute("rows"), "3");
    assert.equal(field.hasAttribute("maxlength"), false, "Existing long descriptions are not truncated");
    const hint = host.querySelector(`[id="${field.getAttribute("aria-describedby")}"]`);
    assert.match(hint?.textContent ?? "", /pronouns.*2–3 sentences.*family roster/);
    assert.match(host.textContent ?? "", /Description.*System Prompt/);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field, "She builds interfaces.");
      field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    });
    assert.equal(current.description, "She builds interfaces.");
    assert.equal(current.system_prompt, "Keep the prompt.");
    await act(async () => {
      setter.call(field, "");
      field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    });
    assert.equal(current.description, "");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
