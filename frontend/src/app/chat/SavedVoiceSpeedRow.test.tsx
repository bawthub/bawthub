/** TASK-3838: a call's Speech speed for a Moshi voice is the speed saved on that voice. */
import "./RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { SpeechSpeedChoices } from "./callSettings";
import type { VoiceCallControls } from "../voiceCallControls";

type Row = { id: string; name: string; enabled: boolean; config: { path_on_server: string; speed?: number; description?: string } };
let rows: Row[] = [];
let puts: { id: string; body: Omit<Row, "id"> }[] = [];
let refuse = false;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (init?.method === "PUT") {
    if (refuse) return Response.json({ detail: "Settings are locked" }, { status: 500 });
    const id = decodeURIComponent(url.split("/").at(-1)!);
    const body = JSON.parse(String(init.body)) as Omit<Row, "id">;
    puts.push({ id, body });
    rows = rows.map((r) => (r.id === id ? { id, ...body } : r));
    return Response.json({ id, ...body });
  }
  return Response.json({ providers: { moshi: { voices: rows } } });
}) as typeof fetch;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const select = () => document.querySelector<HTMLSelectElement>('select[aria-label="Speech speed"]');

async function mount(moshiPath: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const picked: number[] = [];
  const controls = { botLabel: "Ada", voiceId: "v", voices: [{ id: "v", name: "Warm · moshi", speed: false, moshiPath }] } as unknown as VoiceCallControls;
  await act(async () => root.render(<SpeechSpeedChoices controls={controls} speechRate={1.3} onPick={(r) => picked.push(r)} />));
  await settle();
  return { picked, done: async () => { await act(async () => root.unmount()); host.remove(); } };
}
const choose = async (...speeds: number[]) => {
  await act(async () => {
    for (const s of speeds) {
      select()!.value = String(s);
      select()!.dispatchEvent(new window.Event("change", { bubbles: true }));
    }
  });
  await settle();
};

beforeEach(() => {
  puts = [];
  refuse = false;
  rows = [
    { id: "off", name: "Old copy", enabled: false, config: { path_on_server: "a.wav", speed: 0.8 } },
    { id: "warm", name: "Warm", enabled: true, config: { path_on_server: "a.wav", speed: 1.25, description: "kept" } },
  ];
});

test("shows the saved speed of the voice a reply uses, not the call's own rate", async () => {
  const { done } = await mount("a.wav");
  assert.equal(select()!.value, "1.25");
  assert.match(select()!.closest("label")!.title, /Changes Warm everywhere it speaks, not just on this call\. Applies from Ada's next reply\./);
  await done();
});

test("a pick saves on the voice, keeps the rest of it, and leaves the call's own rate alone", async () => {
  const { picked, done } = await mount("a.wav");
  rows[1].name = "Renamed meanwhile";
  await choose(1.4);
  assert.deepEqual(puts, [{ id: "warm", body: { name: "Renamed meanwhile", enabled: true, config: { path_on_server: "a.wav", speed: 1.4, description: "kept" } } }]);
  assert.equal(select()!.value, "1.4");
  await choose(1);
  assert.equal("speed" in puts[1].body.config, false, "normal speed is no saved speed");
  assert.deepEqual(picked, []);
  await done();
});

test("a failed save says so and goes back to what is saved", async () => {
  const { done } = await mount("a.wav");
  refuse = true;
  await choose(1.5);
  assert.equal(select()!.value, "1.25");
  assert.equal(document.querySelector('[role="alert"]')!.textContent, "Speed not saved: Settings are locked");
  await done();
});

test("a Moshi voice nobody saved has no speed to set", async () => {
  const { done } = await mount("other.wav");
  assert.ok(!select());
  await done();
});
