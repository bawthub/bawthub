import assert from "node:assert/strict";
import test from "node:test";
import { pageSender, type PageInput } from "./pageHandoff";

test("what a pointer did says when, so a drag that waits for the network keeps its pace", async (t) => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const sent: PageInput[][] = [];
  const answers: (() => void)[] = [];
  t.mock.method(globalThis, "fetch", (_url: string, { body }: { body: string }) => {
    sent.push(JSON.parse(body).events);
    return new Promise((resolve) => answers.push(() => resolve(new Response("{}"))));
  });
  const send = pageSender("a", () => {});
  send({ type: "down", x: 0.1, y: 0.2 });
  now = 1018.4;
  send({ type: "move", x: 0.2, y: 0.2 });
  now = 1036;
  send({ type: "up", x: 0.3, y: 0.2 });
  send({ type: "text", text: "a" });
  answers.shift()!();
  await new Promise(setImmediate);
  assert.deepEqual(sent, [[{ type: "down", x: 0.1, y: 0.2, t: 1000 }], [
    { type: "move", x: 0.2, y: 0.2, t: 1018 }, { type: "up", x: 0.3, y: 0.2, t: 1036 }, { type: "text", text: "a" }]]);
});
