import assert from "node:assert/strict";
import test from "node:test";
import { holdPrivateThread } from "./usePrivateThreadEnd";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a pane remount or split toggle keeps the private session", async () => {
  let ended = 0;
  const release = holdPrivateThread("t1", () => { ended += 1; }, 20);
  release();                                                     // pane unmounts
  const again = holdPrivateThread("t1", () => { ended += 1; }, 20); // and remounts
  await wait(40);
  assert.equal(ended, 0);
  again();
  await wait(40);
  assert.equal(ended, 1);                                        // really left
});

test("a second pane on the same thread keeps it open until both leave", async () => {
  let ended = 0;
  const a = holdPrivateThread("t2", () => { ended += 1; }, 10);
  const b = holdPrivateThread("t2", () => { ended += 1; }, 10);
  a();
  await wait(25);
  assert.equal(ended, 0);
  b();
  await wait(25);
  assert.equal(ended, 1);
});
