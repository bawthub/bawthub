import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import type { BotEditorTab } from "../_lib/editorTabs";
import { ViewTabPanel, ViewTabs } from "@/lib/ui/ViewTabs";
import { BOT_EDITOR_VIEWS_ID, BotEditorTabPanel, botEditorSectionId, botEditorViewOptions } from "./BotEditorTabs";

const window = new Window({ url: "http://localhost/bots?bot=fixture" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Event: { configurable: true, value: window.Event },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

/** Stands in for an unsaved item editor that keeps its draft in local state. */
function DraftEditor() {
  const [edits, setEdits] = useState(0);
  return <button type="button" id="draft" onClick={() => setEdits((n) => n + 1)}>edits:{edits}</button>;
}

/** The header-row views (as ToolsViews renders them) over the editor's one panel. */
function Editor() {
  const [tab, setTab] = useState<BotEditorTab>("context");
  return (
    <>
      <ViewTabs label="Bot settings" idBase={BOT_EDITOR_VIEWS_ID} panel
        items={botEditorViewOptions.map((o) => ({ key: o.value, label: o.label }))}
        value={tab} onChange={setTab} />
      <ViewTabPanel idBase={BOT_EDITOR_VIEWS_ID} value={tab}>
        <BotEditorTabPanel tab="context" active={tab}><DraftEditor /></BotEditorTabPanel>
        <BotEditorTabPanel tab="prompt" active={tab}><p>prompt</p></BotEditorTabPanel>
      </ViewTabPanel>
    </>
  );
}

test("TASK-2092/2168: an unsaved draft in one view survives switching to another and back", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(<Editor />));

  const tab = (label: string) => [...container.querySelectorAll('[role="tab"]')]
    .find((node) => node.textContent === label) as unknown as HTMLButtonElement;
  const draft = () => container.querySelector("#draft")!.textContent;
  const section = (t: BotEditorTab) => container.querySelector(`#${botEditorSectionId(t)}`)!;

  await act(async () => (container.querySelector("#draft") as unknown as HTMLButtonElement).click());
  await act(async () => (container.querySelector("#draft") as unknown as HTMLButtonElement).click());
  assert.equal(draft(), "edits:2");

  await act(async () => tab("Prompt").click());
  assert.equal(section("context").hasAttribute("hidden"), true);
  assert.equal(section("prompt").hasAttribute("hidden"), false);
  const panel = container.querySelector('[role="tabpanel"]')!;
  assert.equal(panel.getAttribute("aria-labelledby"), tab("Prompt").id);

  await act(async () => tab("Context & memory").click());
  assert.equal(section("context").hasAttribute("hidden"), false);
  assert.equal(draft(), "edits:2");

  await act(async () => root.unmount());
});
