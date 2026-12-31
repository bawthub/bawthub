/** TASK-5048: a picture drawn while the app can't load its own parts would be kept, and shown as if the page were broken. */
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/" });
for (const [key, value] of Object.entries({ window: win, document: win.document, navigator: win.navigator, HTMLIFrameElement: win.HTMLIFrameElement, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, key, { configurable: true, value });
}
let stylesLoad = true;
let drawn = 0;
mock.module("@/lib/htmlCard/appStyles", { namedExports: { getAppStyles: async () => { if (!stylesLoad) throw new Error("502"); return {}; } } });
mock.module("@/lib/pageCapture/image", { namedExports: { pageImage: async () => ({}) } });
mock.module("./PlaygroundViewer", { namedExports: { ArtifactText: () => { drawn += 1; return null; } } });

test("no picture is made of an app-styled page whose styles didn't load", async () => {
  const { default: PlaygroundPicture } = await import("./PlaygroundPicture");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<PlaygroundPicture />));
  const text = '<head><meta name="bawthub-styles" content="app"></head><p>Hi</p>';
  stylesLoad = false;
  await assert.rejects(window.drawPlaygroundItem!({ kind: "html", text, width: 1280 }), /didn't load.*read it again/);
  assert.equal(drawn, 0);
  await act(async () => root.unmount());
});
