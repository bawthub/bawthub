/** TASK-4523: the call menu's Speech speed is the bot's own; blank follows its voice's, else the site's (TASK-4962). */
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { SpeechSpeedChoices } from "./callSettings";
import type { VoiceCallControls } from "../voiceCallControls";

const row = (id: string, enabled: boolean, speed: number) => ({ id, name: id, enabled, config: { path_on_server: "a.wav", speed } });
let writes = 0;
let refuse = false;
let azureRate: string | null = null;
globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  if (init?.method && init.method !== "GET") writes += 1;
  return refuse ? new Response(null, { status: 403 })
    : Response.json({ providers: { azure: { settings: { default_rate: azureRate } }, playback: { settings: { speech_speed: 1.1 } }, moshi: { voices: [row("hidden", false, 0.8), row("warm", true, 1.15)] } } });
}) as typeof fetch;

const VOICES = [
  { id: "warm", name: "Warm · moshi", speed: true, moshiPath: "a.wav" },
  { id: "new", name: "New · moshi", speed: true, moshiPath: "other.wav" },
  { id: "cloud", name: "Cloud · azure", speed: true },
  { id: "plain", name: "Plain · pocket", speed: false },
];
const select = () => document.querySelector<HTMLSelectElement>('select[aria-label="Speech speed, this bot only"]');
const erase = () => document.querySelector<HTMLButtonElement>("button");
const shown = () => select()!.selectedOptions[0].textContent;

async function mount(voiceId: string, speed: number | null = null) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const picked: (number | null)[] = [];
  const controls = { botLabel: "Ada", voiceId, voices: VOICES, speed, setSpeed: (s: number | null) => picked.push(s) } as unknown as VoiceCallControls;
  await act(async () => root.render(<SpeechSpeedChoices controls={controls} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const pick = (value: string) => act(async () => {
    select()!.value = value;
    select()!.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  return { picked, pick, done: async () => { await act(async () => root.unmount()); host.remove(); } };
}

beforeEach(() => { writes = 0; refuse = false; });

test("blank shows the speed a reply uses: the voice's, else the site's", async () => {
  for (const [voice, text] of [["warm", "Default (1.15×)"], ["new", "Default (1.1×)"], ["cloud", "Default (1.1×)"]]) {
    const { done } = await mount(voice);
    assert.equal(shown(), text);
    assert.ok(!erase(), "nothing saved, nothing to erase");
    await done();
  }
  azureRate = "slow";
  const own = await mount("cloud");
  assert.equal(shown(), "Default", "Azure's own rate wins, and is no number");
  await own.done();
  azureRate = null;
  refuse = true;
  const { done } = await mount("warm");
  assert.equal(shown(), "Default", "unread, it names no speed");
  await done();
});

test("a pick is the bot's, and never touches the voice", async () => {
  const { picked, pick, done } = await mount("warm", 1.33);
  assert.equal(shown(), "1.33×", "a speed set elsewhere is still offered");
  assert.match(select()!.closest("label")!.title, /Only Ada; other bots with this voice keep their speed/);
  await pick("1.4");
  await pick("1");
  await pick("");
  assert.deepEqual(picked, [1.4, 1, null]);
  assert.equal(erase()!.textContent, "Default (1.15×)");
  await act(async () => erase()!.click());
  assert.deepEqual(picked, [1.4, 1, null, null], "Default erases the bot's");
  assert.equal(writes, 0);
  await done();
});

test("a voice that would ignore a speed has no row", async () => {
  const { done } = await mount("plain");
  assert.ok(!select());
  await done();
});
