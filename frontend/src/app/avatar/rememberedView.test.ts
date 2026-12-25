import { afterEach, it } from "node:test";
import assert from "node:assert/strict";
import { OWN_VIEW_ID, ownView, rememberView, startingView, startsAtSavedView } from "./rememberedView";
import type { Preset } from "./types";

const g = globalThis as { window?: unknown };
const realWindow = g.window;
afterEach(() => { g.window = realWindow; });

function fakeStorage() {
  const kept = new Map<string, string>();
  g.window = {
    localStorage: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => { kept.set(k, v); },
    },
  };
  return kept;
}

const framings = (distance: number): Preset[] => [
  { id: "auto-full", name: "Full Body", pos: [0, 1, 3 * distance], tgt: [0, 1, 0] },
  { id: "auto-upper", name: "Upper Body", pos: [0, 1.2, 2 * distance], tgt: [0, 1.2, 0] },
  { id: "auto-face", name: "Face", pos: [0, 1.5, distance], tgt: [0, 1.5, 0] },
];

it("starts at Upper until the user leaves a view, per model", () => {
  fakeStorage();
  assert.equal(startingView("a", framings(1)).id, "auto-upper");
  rememberView("a", ownView([1, 2, 3], [0, 1, 0]));
  assert.deepEqual(startingView("a", framings(1)), { id: OWN_VIEW_ID, name: "", pos: [1, 2, 3], tgt: [0, 1, 0] });
  assert.equal(startingView("b", framings(1)).id, "auto-upper");
});

it("a picked framing replaces the user's own view and is fitted to the window it reopens in", () => {
  fakeStorage();
  rememberView("a", ownView([1, 2, 3], [0, 1, 0]));
  rememberView("a", framings(1)[2]);
  assert.deepEqual(startingView("a", framings(1.5)), framings(1.5)[2]);
});

it("a saved angle that was deleted still opens where it was; a broken entry is ignored", () => {
  const kept = fakeStorage();
  rememberView("a", { id: "cam-1", name: "Side", pos: [2, 1, 0], tgt: [0, 1, 0] });
  assert.deepEqual(startingView("a", framings(1)).pos, [2, 1, 0]);
  kept.set("a", '{"pos":[1,2,3],"tgt":[0,1,0]}'); // saved by the desktop app before framings had names
  assert.deepEqual(startingView("a", framings(1)).pos, [1, 2, 3]);
  kept.set("a", "{oops");
  assert.equal(startingView("a", framings(1)).id, "auto-upper");
});

it("the first picture waits for the model's measurements only when its framing needs them", () => {
  fakeStorage();
  const savedUpper: Preset[] = [{ id: "cam-1", name: "Upper Body", pos: [0, 1, 2], tgt: [0, 1, 0] }];
  assert.equal(startsAtSavedView("a", []), false);
  assert.equal(startsAtSavedView("a", savedUpper), true);
  rememberView("a", framings(1)[2]);
  assert.equal(startsAtSavedView("a", savedUpper), false);
  rememberView("a", ownView([1, 2, 3], [0, 1, 0]));
  assert.equal(startsAtSavedView("a", []), true);
});
