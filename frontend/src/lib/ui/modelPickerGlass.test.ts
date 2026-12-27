import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { toolsApi } from "@/app/tools/api";
import { AddModelDialog } from "@/app/models/AddModelDialog";
import { ModelPickerModal } from "@/app/models/ModelPickerModal";
import { ViewportOverlay } from "./ViewportOverlay";

const read = (file: string) => readFileSync(new URL(`../../app/models/${file}`, import.meta.url), "utf8");
const picker = read("ModelPickerShell.tsx") + read("ModelPickerModal.tsx") + read("MediaModelPicker.tsx");
const endpoints = read("EndpointPickerList.tsx");

test("model picker has one glass blur, no animated glass transform or blurred scrim", () => {
  assert.match(picker, /"floating-glass-surface/);
  assert.doesNotMatch(picker, /backdrop-blur|slide-in-from-bottom|zoom-in/);
  assert.match(picker, /bg-slate-950 sm:bg-slate-950\/80/);
  // The shell's popup layer keeps the notice host's endlessly animated relay behind this sheet.
  assert.match(picker, /<PopupShell/);
  assert.doesNotMatch(picker, /layer="page"/);
});

test("neither model list nests backdrop filters inside the scrollable panel", () => {
  assert.doesNotMatch(endpoints, /backdrop-blur/);
  assert.match(picker, /sticky top-0/); // Alias-mode group header remains pinned.
  assert.match(endpoints, /sticky top-0/); // Endpoint-mode group header remains pinned.
});

test("model picker and add-model dialog close on Escape without closing the overlay underneath", async t => {
  const window = new Window({ url: "http://localhost/" });
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window },
    document: { configurable: true, value: window.document },
    HTMLElement: { configurable: true, value: window.HTMLElement },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [] }));
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [] }));
  const { createRoot } = await import("react-dom/client");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function Fixture() {
    const [background, setBackground] = useState(true);
    const [surface, setSurface] = useState<"picker" | "add" | null>(null);
    if (!background) return null;
    return createElement(ViewportOverlay, { role: "dialog", "aria-label": "Underlying schedule", onClose: () => setBackground(false), children: [
      createElement("button", { key: "trigger", onClick: () => setSurface("picker") }, "Choose model"),
      createElement(ModelPickerModal, { key: "picker", open: surface === "picker", onClose: () => setSurface(null), value: "", onChange: () => {}, models: [], onAddModel: () => setSurface("add") }),
      createElement(AddModelDialog, { key: "add", open: surface === "add", onClose: () => setSurface(null) }),
    ] });
  }
  const dialog = (label: string) => document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${label}"]`);
  async function escape(panel: HTMLElement) {
    await act(async () => { panel.dispatchEvent(new (window.KeyboardEvent as unknown as typeof KeyboardEvent)("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  }
  try {
    await act(async () => root.render(createElement(Fixture)));
    const underlying = dialog("Underlying schedule")!;
    const trigger = underlying.querySelector("button")!;
    await act(async () => { trigger.focus(); trigger.click(); });
    const panel = dialog("Select model")!;
    // Focusing search at open would raise the phone keyboard over the list.
    assert.ok(document.activeElement === panel, "initial focus belongs to the panel, not search");
    await escape(panel);
    assert.ok(dialog("Select model") === null);
    assert.ok(dialog("Underlying schedule") === underlying);
    assert.ok(document.activeElement === trigger);

    await act(async () => trigger.click());
    const add = Array.from(dialog("Select model")!.querySelectorAll("button")).find(button => button.textContent?.trim() === "Add model");
    assert.ok(add);
    await act(async () => add.click());
    assert.ok(dialog("Select model") === null);
    await escape(dialog("Add model")!);
    assert.ok(dialog("Add model") === null);
    assert.ok(dialog("Underlying schedule") === underlying);
    await escape(underlying);
    assert.ok(dialog("Underlying schedule") === null);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await window.happyDOM.close();
  }
});
