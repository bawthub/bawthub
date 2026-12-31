// TASK-5000: what the open bell lists while its live lists change.
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useSteadyRows } from "./useSteadyRows";

const window = new Window();
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

type Row = { id: string; text: string };
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id, text: id }));

async function bell(showNew = false) {
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.createElement("div"));
  let shown: readonly Row[] = [];
  function List({ live, open, ready }: { live: Row[]; open: boolean; ready: boolean }) {
    shown = useSteadyRows(live, { open, ready, idOf: (row) => row.id, showNew }).rows;
    return null;
  }
  return async (live: Row[], { open = true, ready = true } = {}) => {
    await act(async () => root.render(<List live={live} open={open} ready={ready} />));
    return shown.map((row) => row.text);
  };
}

test("a row that goes keeps its place, a new one waits, and closing catches up", async () => {
  const show = await bell();
  assert.deepEqual(await show(rows("a", "b")), ["a", "b"]);
  assert.deepEqual(await show(rows("new", "b")), ["a", "b"]);
  assert.deepEqual(await show(rows("new", "b"), { open: false }), ["new", "b"]);
  assert.deepEqual(await show(rows("new", "b")), ["new", "b"]);
});

test("a kept row shows its current content", async () => {
  const show = await bell();
  await show([{ id: "a", text: "running" }]);
  assert.deepEqual(await show([{ id: "a", text: "succeeded" }]), ["succeeded"]);
  assert.deepEqual(await show([]), ["succeeded"]);
});

test("rows that load after the bell opens come in", async () => {
  const show = await bell();
  assert.deepEqual(await show([], { ready: false }), []);
  assert.deepEqual(await show(rows("a")), ["a"]);
  assert.deepEqual(await show(rows("b", "a"), { ready: false }), ["a"]);
});

test("an approval shows at once, and a decided one keeps its place", async () => {
  const show = await bell(true);
  await show(rows("a", "b"));
  assert.deepEqual(await show(rows("new", "a")), ["new", "a", "b"]);
});
