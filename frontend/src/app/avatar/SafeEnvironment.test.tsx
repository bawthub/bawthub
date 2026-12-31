import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act, Suspense, use } from "react";
import { Window } from "happy-dom";
import { environmentFile } from "./environments";

const window = new Window();
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

/** Each image, loading until the test says how it went. */
const images = new Map<string, { promise: Promise<void>; load: () => void; fail: (e: Error) => void }>();
const image = (preset: string) => {
  const file = environmentFile(preset)!;
  if (!images.has(file)) {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    images.set(file, { promise, load: resolve, fail: reject });
  }
  return images.get(file)!;
};
const presetOf = (file: string) => ["city", "sunset", "forest"].find((p) => environmentFile(p) === file)!;
mock.module("@react-three/drei", { namedExports: { Environment: ({ files }: { files: string }) => {
  use(image(presetOf(files)).promise);
  return <i>{presetOf(files)}</i>;
} } });

test("the avatar stays, in the old lighting, until the new image is in", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { default: SafeEnvironment } = await import("./SafeEnvironment");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const root = createRoot(host as unknown as Element, { onCaughtError: () => {} });
  const show = (preset: string) => act(async () => root.render(
    <Suspense fallback={<b>everything hidden</b>}><SafeEnvironment preset={preset} /><u>avatar</u></Suspense>,
  ));

  await show("city");
  assert.equal(host.innerHTML, "<u>avatar</u>", "the first image doesn't hold it up either");
  await act(async () => image("city").load());
  assert.equal(host.innerHTML, "<i>city</i><u>avatar</u>");

  await show("sunset");
  assert.equal(host.innerHTML, "<i>city</i><u>avatar</u>", "still loading");
  await act(async () => image("sunset").load());
  assert.equal(host.innerHTML, "<i>sunset</i><u>avatar</u>");

  await show("forest");
  await act(async () => image("forest").fail(new Error("offline")));
  assert.equal(host.innerHTML, "<u>avatar</u>", "a failed image leaves the scene's own lights");
  await show("city");
  assert.equal(host.innerHTML, "<i>city</i><u>avatar</u>", "and another can be picked");
  await act(async () => root.unmount());
});
