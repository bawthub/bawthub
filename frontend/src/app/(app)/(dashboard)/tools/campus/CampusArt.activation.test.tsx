import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { CampusArt } from "./CampusArt";
import { layoutCampus } from "./campusLayout";
import type { PlaceId } from "./campusModel";

test("painted buildings activate their own destination; ground is not a navigation target", async () => {
  const win = new Window({ url: "https://campus.example.test/" });
  const old = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true });
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const clicked: PlaceId[] = [];
  const refs = new Map<PlaceId, SVGGElement>();
  const layout = layoutCampus({ runtimes: [], houses: [], strayHouses: [], hasCafe: true, counts: {} });
  try {
    await act(async () => {
      root.render(<CampusArt layout={layout} looks={{}} paths={[]} onActivate={(id) => clicked.push(id)}
        buildingRef={(id, el) => { if (el) refs.set(id, el); else refs.delete(id); }} />);
    });
    const targets = host.querySelectorAll("[data-campus-building]");
    assert.equal(targets.length, 2);
    for (const target of targets) {
      const face = target.querySelector("polygon");
      assert.ok(face);
      await act(async () => { face.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); });
      assert.equal(clicked.at(-1), target.getAttribute("data-campus-building"));
    }
    assert.deepEqual(clicked.toSorted(), layout.buildings.map((b) => b.id).toSorted());
    assert.equal(refs.size, 2);
    host.querySelector("ellipse")!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert.equal(clicked.length, 2);
  } finally {
    await act(async () => root.unmount());
    Object.assign(globalThis, old);
    await win.happyDOM.close();
  }
});

test("portrait paints connected roads above lawns but below buildings, without navigation targets", async () => {
  const win = new Window({ url: "https://campus.example.test/" });
  const old = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true });
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const clicked: PlaceId[] = [];
  const layout = layoutCampus({
    runtimes: [], houses: [], strayHouses: ["sample"], hasCafe: true, hasPlayground: true, counts: {},
  }, true);
  try {
    await act(async () => {
      root.render(<CampusArt layout={layout} looks={{}} paths={layout.paths} portrait
        onActivate={(id) => clicked.push(id)} buildingRef={() => {}} />);
    });
    const svg = host.querySelector("svg")!;
    const layers = [...svg.children];
    const lawns = host.querySelector("[data-campus-lawns]")!;
    const roads = host.querySelector("[data-campus-roads]")!;
    const buildings = host.querySelectorAll("[data-campus-building]");
    assert.ok(layers.indexOf(lawns) < layers.indexOf(roads));
    assert.equal(lawns.querySelectorAll("polygon").length, layout.buildings.length);
    assert.equal(roads.querySelectorAll("path").length, layout.paths.length);
    for (const building of buildings) {
      assert.ok(layers.indexOf(roads) < layers.indexOf(building));
      assert.equal(building.querySelectorAll('polygon[fill="#20382e"], polygon[fill="#3a3550"]').length, 0,
        "a later lawn must not bury a doorstep connection");
    }
    roads.querySelector("path")!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    lawns.querySelector("polygon")!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    assert.deepEqual(clicked, []);
    const face = buildings[0].querySelector("polygon")!;
    await act(async () => { face.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); });
    assert.deepEqual(clicked, [buildings[0].getAttribute("data-campus-building")]);
  } finally {
    await act(async () => root.unmount());
    Object.assign(globalThis, old);
    await win.happyDOM.close();
  }
});
