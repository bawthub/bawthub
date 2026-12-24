import { afterEach, it } from "node:test";
import assert from "node:assert/strict";
import { readView, rememberView } from "./rememberedView";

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

it("a picked camera angle replaces the view the user had dragged to", () => {
  fakeStorage();
  rememberView("model-a", { pos: [1, 2, 3], tgt: [0, 1, 0] });
  const face = { id: "auto-face", name: "Face", pos: [0, 1.5, 0.6], tgt: [0, 1.5, 0] } as Parameters<typeof rememberView>[1];
  rememberView("model-a", face);
  assert.deepEqual(readView("model-a"), { pos: [0, 1.5, 0.6], tgt: [0, 1.5, 0] });
  assert.equal(readView("model-b"), null);
});

it("without a key nothing is kept, and a broken entry is ignored", () => {
  const kept = fakeStorage();
  rememberView(undefined, { pos: [1, 2, 3], tgt: [0, 1, 0] });
  assert.equal(kept.size, 0);
  kept.set("model-a", "{oops");
  assert.equal(readView("model-a"), null);
});
