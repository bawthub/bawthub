import assert from "node:assert/strict";
import { test } from "node:test";
import { botActionsReceiver } from "./botActionsRequest";

const slugs = (...names: string[]) => new Set(names);
const known = slugs("nova", "qlocal");
const nova = "nova";
const qlocal = "qlocal";

test("a rendered bot is answered by its rail item, never summoned", () => {
  assert.equal(botActionsReceiver(nova, slugs("nova"), known), "rail");
});

test("a known bot the rail doesn't render is summoned, every time it is asked", () => {
  // Hidden, and the repeat request while its detached card is open: the list
  // stays the only receiver (the detached item never answers).
  assert.equal(botActionsReceiver(qlocal, slugs("nova"), known), "summon");
  assert.equal(botActionsReceiver(qlocal, slugs("nova"), known), "summon");
  // While prefs load the rail renders nothing, so every known bot is summoned.
  assert.equal(botActionsReceiver(nova, slugs(), known), "summon");
});

test("revealing a summoned bot hands it to the rail", () => {
  // The list drops its detached item as soon as the receiver is no longer "summon".
  assert.equal(botActionsReceiver(qlocal, slugs("nova", "qlocal"), known), "rail");
});

test("an unknown bot gets no receiver, so the badge keeps the native menu", () => {
  assert.equal(botActionsReceiver("ghost", slugs("nova"), known), "none");
});
