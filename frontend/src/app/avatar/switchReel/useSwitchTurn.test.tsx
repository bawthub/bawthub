import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useSwitchTurn } from "./useSwitchTurn";

const window = new Window();
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("a switch is due until its placard has gone, through a model reload and further switches", async () => {
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.createElement("div"));
  let switched!: ReturnType<typeof useSwitchTurn>;
  function Probe({ slug, ready }: { slug: string | null; ready: boolean }) { switched = useSwitchTurn(slug, ready); return null; }
  const show = (slug: string | null, ready = true) => act(() => root.render(<Probe slug={slug} ready={ready} />));

  await show(null, false);
  await show("ann", false);
  await show("bob", false);
  await show("bob");
  assert.equal(switched.turn, 0, "the bot she opens with isn't a switch");

  await show("cid");
  assert.equal(switched.turn, 1);
  await show("cid", false);
  await show(null, false);
  await show("cid");
  assert.equal(switched.turn, 1, "still due with the new avatar");

  await show("dee", false);
  await act(() => switched.done(1));
  assert.equal(switched.turn, 2, "an earlier one ending doesn't drop a newer switch");
  await act(() => switched.done(2));
  assert.equal(switched.turn, 0);

  await show("cid");
  assert.equal(switched.turn, 3, "back to an earlier bot is a switch too");
  await act(() => root.unmount());
});
