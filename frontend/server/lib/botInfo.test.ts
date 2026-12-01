import assert from "node:assert/strict";
import test, { before, mock } from "node:test";

// TASK-1329: an enforcement read (`fresh`) must never answer from a stale roster.
// A failed refresh means "every bot unknown", so tag checks fail restrictive.
type Upstream = () => Response;
let upstream: Upstream = () => Response.json({ data: [] });
let botInfo: typeof import("./botInfo");
let eligibility: typeof import("./dispatchEligibility");

const roster = (tags: string[]) => () => Response.json({ object: "list", data: [{ slug: "byte", tags }] });

before(async () => {
  mock.module("./llmUrl", { namedExports: { resolveLlmUrl: async () => "http://llm.test" } });
  mock.method(globalThis, "fetch", async () => upstream());
  mock.method(console, "error", () => {});
  botInfo = await import("./botInfo");
  eligibility = await import("./dispatchEligibility");
});

test("a failed fresh read yields no bots, never the stale cached roster", async () => {
  upstream = roster([]);
  assert.deepEqual((await botInfo.getBotInfo("byte", { fresh: true }))?.tags, []);
  assert.equal(await eligibility.canDispatchTo("byte"), true);

  // The user tags byte inactive, then llm-bawt can't be reached.
  for (const failure of [
    () => { throw new TypeError("fetch failed"); },
    () => new Response("down", { status: 503 }),
    () => new Response("not json", { status: 200 }),
    () => Response.json({ detail: "no list" }),
  ] satisfies Upstream[]) {
    upstream = failure;
    assert.equal(await botInfo.getBotInfo("byte", { fresh: true }), null);
    assert.deepEqual(await botInfo.listBots({ fresh: true }), []);
    assert.equal(await eligibility.canDispatchTo("byte"), false);
    assert.equal((await eligibility.loadDispatchableBots())("byte"), false);
  }
});

test("display lookups keep the last good roster through a failed refresh", async () => {
  upstream = roster(["coder"]);
  await botInfo.listBots({ fresh: true });
  upstream = () => new Response("down", { status: 503 });
  assert.equal(await botInfo.getBotInfo("byte", { fresh: true }), null);
  // The failed read did not overwrite the cache with an empty roster.
  assert.deepEqual((await botInfo.getBotInfo("byte"))?.tags, ["coder"]);
});

test("strict fresh lookups distinguish directory failure from an unknown bot", async () => {
  upstream = roster(["coder"]);
  await botInfo.getBotInfo("byte", { fresh: true });
  for (const failure of [
    () => { throw new TypeError("fetch failed"); },
    () => new Response("down", { status: 503 }),
    () => new Response("not json", { status: 200 }),
    () => Response.json({ detail: "no list" }),
  ] satisfies Upstream[]) {
    upstream = failure;
    await assert.rejects(botInfo.getBotInfo("byte", { fresh: true, throwOnError: true }));
    // Opting into errors must not change existing display fallback semantics.
    assert.deepEqual((await botInfo.getBotInfo("byte"))?.tags, ["coder"]);
  }
  upstream = () => Response.json({ data: [] });
  assert.equal(await botInfo.getBotInfo("unknown", { fresh: true, throwOnError: true }), null);
});

test("a fresh read sees a new tag at once despite the TTL cache", async () => {
  upstream = roster([]);
  await botInfo.listBots({ fresh: true });
  upstream = roster(["inactive"]);
  assert.deepEqual((await botInfo.getBotInfo("byte"))?.tags, []);
  assert.equal(await eligibility.canDispatchTo("byte"), false);
});
