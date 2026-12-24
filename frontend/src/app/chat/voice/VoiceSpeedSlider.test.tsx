/** TASK-3936: the chat Voice menu's Speed slider saves on release and shows what is saved. */
import "../RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import VoiceSpeedSlider from "./VoiceSpeedSlider";

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const slider = () => document.querySelector<HTMLInputElement>('input[aria-label="Speech speed"]')!;
const readout = () => slider().closest("label")!.lastElementChild!.textContent;

/** Bypasses React's value tracking, as a real drag does. */
const drag = (value: number) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(slider()), "value")!.set!.call(slider(), String(value));
  slider().dispatchEvent(new window.Event("input", { bubbles: true }));
});
const release = () => act(async () => { slider().dispatchEvent(new window.Event("change", { bubbles: true })); });

async function mount(save: (speed: number) => Promise<void>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  function Harness() {
    const [speed, setSpeed] = useState(1.25);
    return <VoiceSpeedSlider name="Warm" speed={speed} onSave={async (s) => { await save(s); setSpeed(s); }} />;
  }
  await act(async () => root.render(<Harness />));
  return async () => { await act(async () => root.unmount()); host.remove(); };
}

test("shows the saved speed and says, in the open, that it changes the voice everywhere", async () => {
  const done = await mount(async () => {});
  assert.equal(readout(), "1.25×");
  assert.match(document.body.textContent!, /Changes Warm everywhere it speaks, from the next reply\./);
  await done();
});

test("a drag saves once, on release", async () => {
  const saved: number[] = [];
  const done = await mount(async (s) => { saved.push(s); });
  await drag(1.3);
  await drag(1.4);
  assert.equal(readout(), "1.4×");
  assert.deepEqual(saved, []);
  await release();
  await settle();
  assert.deepEqual(saved, [1.4]);
  assert.equal(readout(), "1.4×");
  await done();
});

test("a failed save goes back to the saved speed and says so", async () => {
  const done = await mount(async () => { throw new Error("Settings are locked"); });
  await drag(1.5);
  await release();
  await settle();
  assert.equal(readout(), "1.25×");
  assert.equal(document.querySelector('[role="alert"]')!.textContent, "Speed not saved: Settings are locked");
  await done();
});

test("picks made during a save wait their turn, and only the last one is saved", async () => {
  const saved: number[] = [];
  let finish = () => {};
  const done = await mount(async (s) => { saved.push(s); if (s === 1.3) await new Promise<void>((r) => { finish = r; }); });
  for (const s of [1.3, 1.4, 0.9]) { await drag(s); await release(); }
  await settle();
  assert.deepEqual(saved, [1.3]);
  finish();
  await settle();
  assert.deepEqual(saved, [1.3, 0.9]);
  assert.equal(readout(), "0.9×");
  await done();
});
