import assert from "node:assert/strict";
import test, { before } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { isTimelineRange, rangeClocks, rangeLabel, type TimelineRange } from "./timelineRange";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let Fields: typeof import("./TimelineRangeFields").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ default: Fields } = await import("./TimelineRangeFields"));
  ({ createRoot } = await import("react-dom/client"));
});
function mount(disabled = false) {
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const changes: TimelineRange[] = [];
  act(() => root.render(<Fields range={{ kind: "recent", days: 7 }} today="2026-11-08" tz="America/New_York" disabled={disabled} onChange={(r) => changes.push(r)} />));
  const input = (label: string) => {
    const el = [...host.querySelectorAll("label")].find((el) => el.textContent?.startsWith(label));
    assert.ok(el, `missing ${label} label`);
    return el.querySelector("input")!;
  };
  const set = (label: string, value: string) => act(() => {
    const field = input(label);
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
  });
  const submit = () => act(() => { host.querySelector("form")!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true })); });
  return { host, changes, input, set, submit, close: () => { act(() => root.unmount()); host.remove(); } };
}

test("date/time edits do not commit until Apply; blank clocks preserve whole days", () => {
  const ui = mount();
  assert.equal(ui.input("Start date").value, "2026-11-02");
  assert.equal(ui.input("End date").value, "2026-11-08");
  ui.set("Start date", "2026-11-01");
  ui.set("Start time", "09:15");
  ui.set("End time", "17:30");
  assert.deepEqual(ui.changes, []);
  ui.submit();
  assert.deepEqual(ui.changes, [{ kind: "custom", from: "2026-11-01", to: "2026-11-08", fromTime: "09:15", toTime: "17:30" }]);
  ui.set("Start time", ""); ui.set("End time", "");
  ui.submit();
  assert.deepEqual(ui.changes[1], { kind: "custom", from: "2026-11-01", to: "2026-11-08" });
  assert.match(ui.host.textContent!, /earlier start and later end/);
  ui.close();
});

test("custom range validates dates and keeps the precise editor disabled on preference failure", () => {
  const ui = mount();
  ui.set("Start date", "2026-01-01"); ui.submit();
  assert.deepEqual(ui.changes, []);
  assert.match(ui.host.querySelector("[role=alert]")!.textContent!, /up to 90 days/);
  ui.close();
  const readonly = mount(true);
  assert.equal(readonly.host.querySelector("fieldset")!.disabled, true);
  readonly.close();
});

test("same-day reversed or empty clock intervals never commit; omitted end includes the remaining day", () => {
  const ui = mount();
  ui.set("Start date", "2026-11-08");
  for (const [start, end] of [["18:00", "09:00"], ["18:00", "18:00"], ["", "00:00"]]) {
    ui.set("Start time", start); ui.set("End time", end);
    ui.submit();
    assert.equal(ui.changes.length, 0);
    assert.match(ui.host.querySelector("[role=alert]")!.textContent!, /End time must be after/);
  }
  ui.set("Start time", "18:00"); ui.set("End time", "");
  ui.submit();
  assert.deepEqual(ui.changes, [{ kind: "custom", from: "2026-11-08", to: "2026-11-08", fromTime: "18:00" }]);
  ui.set("Start date", "2026-11-07"); ui.set("End time", "09:00");
  ui.submit();
  assert.equal(ui.changes.length, 2); // Earlier clock on a later day is valid.
  ui.close();
});

test("persisted custom dates and clocks are validated; reversed endpoints carry their clocks", () => {
  for (const range of [
    { kind: "recent", days: Infinity }, { kind: "recent", days: 1.2 },
    { kind: "custom", from: "2026-02-30", to: "2026-03-01" },
    { kind: "custom", from: "2026-01-01", to: "2026-12-31" },
    { kind: "custom", from: "2026-09-01", to: "2026-09-02", toTime: "24:00" },
  ]) assert.equal(isTimelineRange(range), false);
  const range = { kind: "custom" as const, from: "2026-09-02", to: "2026-09-01", fromTime: "17:30", toTime: "09:15" };
  assert.equal(isTimelineRange(range), true);
  assert.deepEqual(rangeClocks(range), { fromTime: "09:15", toTime: "17:30" });
  assert.match(rangeLabel(range, 2026), /09:15–17:30/);
});
