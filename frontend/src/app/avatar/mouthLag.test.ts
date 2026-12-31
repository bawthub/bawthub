import assert from "node:assert/strict";
import { test } from "node:test";
import { drawFacts, forgetDraws, mouthLag, noteDraw, noteFrame } from "./mouthLag";

const near = (seconds: number) => assert.ok(Math.abs(mouthLag() - seconds) < 1e-3, `${mouthLag()} is not ${seconds}`);

test("the mouth's lag is what this device takes to draw, whatever a hiccup says (TASK-4808)", () => {
  near(0.03);
  assert.deepEqual(drawFacts(), { avatarFps: null, avatarDrawMs: null });
  for (let i = 0; i < 100; i++) noteFrame(1 / 30);
  near(0.03); // no draw timed yet
  for (const s of [0.02, 0.02, 2, 0.02, 0.02]) noteDraw(s);
  noteFrame(5); // the page was hidden
  near(0.02 + 1 / 60 + 0.02 + 1 / 60);
  assert.deepEqual(drawFacts(), { avatarFps: 30, avatarDrawMs: 20 });
  for (let i = 0; i < 200; i++) noteFrame(0.1);
  for (let i = 0; i < 5; i++) noteDraw(0.15);
  near(0.02 + 0.05 + 0.15 + 1 / 60);
  forgetDraws();
  near(0.03);
});
