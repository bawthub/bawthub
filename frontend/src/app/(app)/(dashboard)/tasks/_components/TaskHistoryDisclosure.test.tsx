import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import TaskHistoryDisclosure from "./TaskHistoryDisclosure";

test("collapsed history has a counted, full-row toggle and an empty controlled panel", () => {
  const html = renderToStaticMarkup(<TaskHistoryDisclosure label="Work log: 29 steps"><p>Retained output</p></TaskHistoryDisclosure>);
  assert.match(html, /Work log: 29 steps/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /min-h-11 w-full/);
  assert.match(html, /hidden=""/);
  assert.doesNotMatch(html, /Retained output/);
});

test("active content is left alone instead of hidden behind a fold", () => {
  const html = renderToStaticMarkup(<TaskHistoryDisclosure label="History" enabled={false}><p>Live work</p></TaskHistoryDisclosure>);
  assert.equal(html, "<p>Live work</p>");
});

test("expanding reveals retained content; refolding and changing task reset the view without deleting input", async () => {
  const window = new Window();
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window },
    document: { configurable: true, value: window.document },
    navigator: { configurable: true, value: window.navigator },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const receipt = "Original SHA and audit text";
  const view = (key: string) => <TaskHistoryDisclosure key={key} label="Work log: 1 step"><p>{receipt}</p></TaskHistoryDisclosure>;
  try {
    await act(async () => root.render(view("one:closed")));
    const button = host.querySelector("button")!;
    const panel = document.getElementById(button.getAttribute("aria-controls")!);
    assert.ok(panel);
    assert.equal(host.textContent?.includes(receipt), false);
    await act(async () => button.click());
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.equal(host.textContent?.includes(receipt), true);
    await act(async () => button.click());
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(host.textContent?.includes(receipt), false);
    await act(async () => button.click());
    assert.equal(host.textContent?.includes(receipt), true);
    await act(async () => root.render(view("two:closed")));
    assert.equal(host.querySelector("button")?.getAttribute("aria-expanded"), "false");
    assert.equal(host.textContent?.includes(receipt), false);
    assert.equal(receipt, "Original SHA and audit text");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await window.happyDOM.close();
  }
});
