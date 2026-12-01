import assert from "node:assert/strict";
import test from "node:test";
import { fetchResumeTurnsOrSettle } from "./useChatStreamSync";

test("resume check settles (clears spinner, surfaces held error) when the turn-logs fetch fails", async () => {
  for (const fetchTurns of [
    async () => null,
    async () => new Response("err", { status: 502 }),
    async () => { throw new Error("network"); },
  ]) {
    let settled = 0;
    const res = await fetchResumeTurnsOrSettle(fetchTurns, () => { settled += 1; });
    assert.equal(res, null);
    assert.equal(settled, 1);
  }
  let settled = 0;
  const ok = await fetchResumeTurnsOrSettle(async () => new Response("{}"), () => { settled += 1; });
  assert.ok(ok?.ok);
  assert.equal(settled, 0, "an OK fetch defers to the pending-turn check");
});
