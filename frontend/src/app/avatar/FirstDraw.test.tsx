import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import * as THREE from "three";
import { Window } from "happy-dom";

const window = new Window();
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let frame: () => void = () => {};
mock.module("@react-three/fiber", { namedExports: { useFrame: (run: () => void) => { frame = run; } } });

test("the model counts as drawn one frame after it and its group are both shown", async () => {
  const { default: FirstDraw } = await import("./FirstDraw");
  const { createRoot } = await import("react-dom/client");
  const group = new THREE.Group();
  group.visible = false;
  const said: boolean[] = [];
  const onDrawn = (drawn: boolean) => { said.push(drawn); };
  const root = createRoot(document.createElement("div") as unknown as Element);
  await act(async () => root.render(<FirstDraw model={{ current: group }} onDrawn={onDrawn} />));

  frame(); frame();
  group.visible = true; // camera placed, model still loading
  frame(); frame();
  const model = new THREE.Group();
  model.visible = false; // loaded, still waiting for its pose
  group.add(model);
  frame(); frame();
  assert.deepEqual(said, [], "a hidden model isn't drawn");

  model.visible = true;
  frame();
  assert.deepEqual(said, [], "this frame is only about to be drawn");
  frame(); frame();
  assert.deepEqual(said, [true], "said once, after the drawing");

  await act(async () => root.unmount());
  assert.deepEqual(said, [true, false], "the next load starts over");
});
