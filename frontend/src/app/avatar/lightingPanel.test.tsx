import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { SceneSettings } from "../SceneLighting";

const window = new Window({ url: "https://app.test/avatar" });
for (const key of ["window", "document", "navigator", "localStorage", "HTMLElement", "Element", "Node", "Event", "MouseEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "MutationObserver", "ResizeObserver"] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === "window" ? window : window[key as keyof Window] });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

test("a furry avatar's softer back light shows in its sliders, and Reset returns to it", async () => {
  const { SceneTab } = await import("../AvatarControlPanel");
  const { defaultSceneSettings } = await import("../SceneLighting");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host as unknown as Element);
  let changed: Partial<SceneSettings> = {};
  const show = (modelPath: string, settings: SceneSettings) => act(async () => root.render(
    <SceneTab modelPath={modelPath} settings={settings} onChange={(patch) => { changed = patch; }} />,
  ));
  const section = (name: string) => [...host.querySelectorAll("p")].find((p) => p.textContent === name)!.parentElement!;
  const reset = () => act(async () => ([...host.querySelectorAll("button")].find((b) => /Reset to Defaults/.test(b.textContent!)) as HTMLElement).click());

  const person = defaultSceneSettings("/models/Someone.vrm");
  for (const fur of ["/models/BawtHubFemale.vrm", "/models/BawtHubMale.vrm"]) {
    const own = defaultSceneSettings(fur);
    await show(fur, own);
    assert.match(section("Back Light").textContent!, /9\.70.*-3\.50/);
    await show(fur, person);
    await reset();
    assert.deepEqual(changed, own);
  }
  assert.deepEqual({ ...defaultSceneSettings("/models/BawtHubMale.vrm"), rimLightIntensity: 45, rimLightPosition: [-1.6, 1.6, -1.8] }, person,
    "only the back light differs");

  await show("/models/BawtHubWoman.vrm", person);
  await reset();
  assert.deepEqual(changed, person, "anyone else keeps the shared lights");
  await act(async () => root.unmount());
});
