import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/avatar?desktop=1" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  localStorage: { configurable: true, value: window.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const app = window as unknown as { __setHidden?: (hidden: boolean) => void };

test("the page follows the app hiding its window, and an older app can't", async () => {
  // Desktop mode is read from the address once, at import.
  const { followAvatarHidden, useAvatarHidden, pageIdle } = await import("./desktopMode");
  let seen: boolean | null | undefined;
  const Probe = () => { seen = useAvatarHidden(); return null; };
  const root = createRoot(window.document.createElement("div") as unknown as Element);
  await act(async () => root.render(createElement(Probe)));
  assert.equal(seen, null);

  await act(async () => followAvatarHidden(async () => { throw new Error("Command avatar_hidden not found"); }));
  assert.equal(seen, null);

  await act(async () => followAvatarHidden(async () => true));
  assert.equal(seen, true);
  await act(async () => app.__setHidden!(false));
  assert.equal(seen, false);

  // Hidden while the first answer was on its way: the later word counts.
  let answer: (hidden: boolean) => void = () => {};
  const asked = followAvatarHidden(() => new Promise<boolean>((r) => { answer = r; }));
  await act(async () => { app.__setHidden!(true); answer(false); await asked; });
  assert.equal(seen, true);

  // Hidden or not, it must notice a dead connection.
  Object.defineProperty(window.document, "visibilityState", { configurable: true, value: "hidden" });
  assert.equal(pageIdle(), false);
  await act(async () => root.unmount());
});
