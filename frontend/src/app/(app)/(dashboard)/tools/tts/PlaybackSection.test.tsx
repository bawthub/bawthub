/** TASK-4962: the site's speech speed is set in Playback, and every "Default" follows it. */
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { useDefaultSpeed } from "./defaultSpeed";
import PlaybackSection from "./PlaybackSection";
import { SectionCardOpen } from "./SectionCard";
import { createTtsSettingsApi, type PlaybackSettings } from "./ttsSettingsApi";

const settings: PlaybackSettings = { chat_output_gain: 1.25, speech_speed: 1 };
const sent: unknown[] = [];
globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  const delta = JSON.parse(String(init?.body)) as Partial<PlaybackSettings>;
  sent.push(delta);
  return Response.json({ settings: { ...settings, ...delta }, changed: true, restart_required: false });
}) as typeof fetch;

const Site = () => <output>{useDefaultSpeed()}</output>;

test("the site's speed is a draft until saved, then every Default follows it", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const api = createTtsSettingsApi("http://voice.test");
  await act(async () => root.render(
    <SectionCardOpen.Provider value><PlaybackSection section={{ settings, defaults: settings }} api={api} /><Site /></SectionCardOpen.Provider>,
  ));
  const slider = document.querySelector<HTMLInputElement>("#default-speech-speed")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(slider), "value")!.set!.call(slider, "1.1");
    slider.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  assert.equal(host.querySelector("output")!.textContent, "1", "nothing changes before Save");
  assert.match(host.textContent!, /Unsaved changes/);
  assert.deepEqual(sent, []);
  // Save lives in the page's save bar, and calls this.
  await act(async () => { await api.patchSettings<PlaybackSettings>("playback", { speech_speed: 1.1 }); });
  assert.deepEqual(sent, [{ speech_speed: 1.1 }]);
  assert.equal(host.querySelector("output")!.textContent, "1.1");
  await act(async () => root.unmount());
  host.remove();
});
