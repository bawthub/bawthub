import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";
import type { MultiProviderVoice } from "../../BawtHubConfigurator";
import { catalogVoiceOf, favoritesFirst, savedFavoriteKey } from "./voiceTags";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

test("one row: picking, playing, starring, renaming and deleting stay separate, one panel at a time", async () => {
  const { default: VoiceRow, useVoicePanels } = await import("./VoiceRow");
  const { createRoot } = await import("react-dom/client");
  const calls: string[] = [];
  function List() {
    const panels = useVoicePanels();
    return (
      <ul data-voice-list="" tabIndex={-1}>
        {["Ann", "Ben"].map((name) => (
          <VoiceRow key={name} name={name} {...panels.of(name)} onSelect={() => calls.push(`pick ${name}`)}
            play={{ state: "idle", onToggle: () => calls.push(`play ${name}`) }}
            favorite={{ on: name === "Ben", onToggle: () => calls.push(`star ${name}`) }}
            managed={{
              savedId: name, onRename: async (next, id) => { calls.push(`rename ${id} ${next}`); },
              onDelete: async (id) => { calls.push(`delete ${id}`); },
            }}
            deleteBlocked={name === "Ben" ? "This is a default voice." : null} />
        ))}
        <VoiceRow name="Catalog only" />
      </ul>
    );
  }
  let pickerClosed = 0;
  const popPicker = pushOverlayEscape(window as unknown as EventTarget, () => { pickerClosed += 1; });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<List />); });
  const button = (label: string) => host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
  const press = async (el: HTMLElement | null | undefined) => { assert.ok(el); await act(async () => { el.click(); }); await settle(); };
  const named = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);

  await press(button("Play Ann"));
  await press(button("Star Ann"));
  await press(button("Unstar Ben"));
  assert.deepEqual(calls.splice(0), ["play Ann", "star Ann", "star Ben"]);
  assert.equal(host.querySelectorAll('[aria-label$="Catalog only"]').length, 0);

  const shown: (string | null)[] = [];
  window.HTMLElement.prototype.scrollIntoView = function () { shown.push(this.textContent); };
  await press(button("Delete Ann"));
  assert.deepEqual(calls, [], "Delete asks first");
  assert.equal(shown.length, 1, "the opened row scrolls into view");
  assert.match(shown[0] ?? "", /Delete Ann from saved voices.*Cancel/, "with its buttons already in it");
  await press(button("Delete Ben"));
  assert.equal(host.querySelectorAll('[role="group"]').length, 1, "opening one closes the other");
  assert.match(host.textContent ?? "", /This is a default voice\./);
  assert.equal(named("Delete") === undefined, true, "a protected voice offers no confirm");

  // Escape closes the row's panel and leaves the picker around it open.
  await act(async () => {
    host.querySelector('[role="group"] button')!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
  });
  assert.equal(host.querySelectorAll('[role="group"]').length, 0);
  assert.equal(pickerClosed, 0);
  assert.equal(document.activeElement?.getAttribute("aria-label"), "Delete Ben");

  await press(button("Delete Ann"));
  await press(named("Delete"));
  assert.deepEqual(calls.splice(0), ["delete Ann"]);

  await press(button("Rename Ann"));
  assert.equal((host.querySelector("form input") as HTMLInputElement).value, "Ann");
  await press(named("Cancel"));
  assert.deepEqual(calls, []);
  await act(async () => root.unmount());
  popPicker();
});

test("deleting a cloned voice says its recording goes too; built-in voices don't", async () => {
  const { DeleteVoicePanel } = await import("./VoiceRowForms");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const panel = (savedId: string, provider: string) => renderToStaticMarkup(
    <DeleteVoicePanel name="Kim" savedId={savedId} provider={provider} blocked={null} onDelete={async () => {}} onClose={() => {}} />);
  assert.match(panel("pocket:kim", "pocket"), /permanently deletes its recording too.*need the original file/);
  for (const id of ["alba", "pocket:alba", "pocket:bawthub-male"]) assert.doesNotMatch(panel(id, "pocket"), /recording/);
  assert.doesNotMatch(panel("kim", "moshi"), /recording/);
});

test("a speed save that fails after its panel closed still says so on its row", async () => {
  const { default: VoiceRow, useVoicePanels } = await import("./VoiceRow");
  const { createRoot } = await import("react-dom/client");
  const saves: { id: string; speed: number | null; ok: () => void; fail: (err: Error) => void }[] = [];
  function List() {
    const panels = useVoicePanels();
    return (
      <ul data-voice-list="" tabIndex={-1}>
        {["Ann", "Ben"].map((name) => (
          <VoiceRow key={name} name={name} {...panels.of(name)}
            managed={{
              savedId: name, speed: 1.1, onRename: async () => {}, onDelete: async () => {},
              onSpeed: (speed, id) => new Promise<void>((ok, fail) => { saves.push({ id, speed, ok, fail }); }),
            }} />
        ))}
      </ul>
    );
  }
  window.HTMLElement.prototype.scrollIntoView = function () {};
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<List />); });
  const button = (label: string) => host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
  const press = async (el: HTMLElement | null | undefined) => { assert.ok(el); await act(async () => { el.click(); }); await settle(); };
  const pick = async (value: string) => {
    const select = host.querySelector("select")!;
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    });
  };
  const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((el) => [el.closest("li")?.querySelector("button[aria-label]")?.getAttribute("aria-label"), el.textContent]);
  const close = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Close");

  for (const leave of [close, () => button("Speed of Ann, 1.1×"), () => button("Speed of Ben, 1.1×")]) {
    await press(button("Speed of Ann, 1.1×"));
    await pick("1.25");
    assert.deepEqual(alerts(), [], "a new try clears the last failure");
    await press(leave());
    const save = saves.pop()!;
    assert.deepEqual([save.id, save.speed], ["Ann", 1.25]);
    await act(async () => { save.fail(new Error("no answer")); });
    await settle();
    assert.equal(alerts().length, 1);
    assert.match(alerts()[0][0] ?? "", /Ann/, "on the row it belongs to");
    assert.equal(alerts()[0][1], "Couldn't change the speed: no answer");
    assert.ok(button("Speed of Ann, 1.1×"), "still showing the speed it kept");
  }
  await press(button("Speed of Ann, 1.1×"));
  assert.equal(alerts().length, 1, "opening the panel again keeps the reason in view");
  await pick("1.25");
  await act(async () => { saves.pop()!.ok(); });
  await settle();
  assert.deepEqual(alerts(), []);
  await act(async () => root.unmount());
});

test("favorites lead without disturbing either half's order", () => {
  assert.deepEqual(favoritesFirst(["a", "b", "c", "d"], (x) => x === "d" || x === "b"), ["b", "d", "a", "c"]);
});

test("a saved voice shares its star with the catalog row for the same recording", () => {
  const catalog = [
    { id: "seed", name: "Seed", provider: "moshi", description: null, extras: { path_on_server: "a.wav" } },
    { id: "saved", name: "Saved", provider: "azure", description: null, extras: {} },
  ] as MultiProviderVoice[];
  assert.equal(savedFavoriteKey(catalog, { provider: "moshi", id: "mine", path: "a.wav" }), "moshi:seed");
  assert.equal(savedFavoriteKey(catalog, { provider: "azure", id: "saved" }), "azure:saved");
  assert.equal(savedFavoriteKey(catalog, { provider: "moshi", id: "gone", path: "z.wav" }), "moshi:gone");
  assert.equal(catalogVoiceOf(catalog, { provider: "pocket", id: "seed" }), undefined);
});
