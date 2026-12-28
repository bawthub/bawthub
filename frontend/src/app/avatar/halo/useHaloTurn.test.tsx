import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useHaloTurn } from "./useHaloTurn";

const window = new Window();
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("a switch is due until its halo has gone, through a model reload and further switches", async () => {
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.createElement("div"));
  let halo!: ReturnType<typeof useHaloTurn>;
  function Probe({ slug, ready }: { slug: string | null; ready: boolean }) { halo = useHaloTurn(slug, ready); return null; }
  const show = (slug: string | null, ready = true) => act(() => root.render(<Probe slug={slug} ready={ready} />));

  await show(null, false);
  await show("ann", false);
  await show("bob", false);
  await show("bob");
  assert.equal(halo.turn, 0, "the bot she opens with isn't a switch");

  await show("cid");
  assert.equal(halo.turn, 1);
  await show("cid", false);
  await show(null, false);
  await show("cid");
  assert.equal(halo.turn, 1, "still due on the new head");

  await show("dee", false);
  await act(() => halo.done(1));
  assert.equal(halo.turn, 2, "an earlier halo ending doesn't drop a newer switch");
  await act(() => halo.done(2));
  assert.equal(halo.turn, 0);

  await show("cid");
  assert.equal(halo.turn, 3, "back to an earlier bot is a switch too");
  await act(() => root.unmount());
});
