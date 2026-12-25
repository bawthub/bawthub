import assert from "node:assert/strict";
import { test } from "node:test";
import { loadMotionFile } from "./useCreatureMotion";

test("a failed motion download is tried again; a missing file is not", async (t) => {
  const file = { version: 3, fps: 30, bones: ["hips"], clips: [{ name: "idle" }] };
  const replies: (() => Response)[] = [
    () => { throw new TypeError("Failed to fetch"); },
    () => new Response("", { status: 503 }),
    () => Response.json(file),
  ];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === "/none.json") { calls++; return new Response("", { status: 404 }); }
    return replies.shift()!();
  });
  assert.equal(await loadMotionFile("/a.json"), null);
  assert.equal(await loadMotionFile("/a.json"), null);
  await loadMotionFile("/a.json");
  assert.equal(replies.length, 0, "each failure was retried");
  await loadMotionFile("/none.json");
  await loadMotionFile("/none.json");
  assert.equal(calls, 1);
});
