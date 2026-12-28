// TASK-4564: llm-bawt reports a bot's new ID; only a verified service caller,
// and only while llm-bawt has exactly one bot under the two IDs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import { routeGuard } from "../middleware/routeGuard";
import { createRenamedBotRoutes, type RenamedBotDeps } from "./renamed-bot";

function app(bots: string[] | Error, verified = true) {
  let moves = 0;
  const deps: RenamedBotDeps = {
    bots: (async () => {
      if (bots instanceof Error) throw bots;
      return bots.map((slug) => ({ slug }));
    }) as unknown as RenamedBotDeps["bots"],
    db: () => ({ $transaction: (async () => {
      moves += 1;
      return { counts: { "AgentTask.agentBotId": 2, "AgentActivity.actorId": 0 }, cards: [], projects: [] };
    }) as never }),
  };
  const a = new Hono<AppEnv>();
  a.use("*", async (c, next) => {
    if (verified) setServiceCaller(c, { kind: "service", verified: true });
    await next();
  });
  a.use("/api/*", routeGuard);
  a.route("/", createRenamedBotRoutes(deps));
  const post = (from: string, body: unknown) => a.request(`/api/system/bots/${from}/renamed`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { post, moves: () => moves };
}

test("moves the rows before and after llm-bawt's own change, and reports counts by column", async () => {
  for (const listed of ["old-one", "new-one"]) {
    const res = await app([listed]).post("old-one", { slug: "new-one" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { slug: "new-one", moved: { "AgentTask.agentBotId": 2 } });
  }
});

test("moves nothing for a person, a bad ID, an unreadable bot list, or IDs that aren't one bot's", async () => {
  const cases: [ReturnType<typeof app>, string, unknown, number][] = [
    [app(["new-one"], false), "old-one", { slug: "new-one" }, 403],
    [app(["new-one"]), "Old One", { slug: "new-one" }, 422],
    [app(["new-one"]), "old-one", { slug: "New One" }, 422],
    [app(["new-one"]), "old-one", null, 422],
    [app(["new-one"]), "new-one", { slug: "new-one" }, 422],
    [app(new Error("down")), "old-one", { slug: "new-one" }, 503],
    [app(["someone-else"]), "old-one", { slug: "new-one" }, 409],
    [app(["old-one", "new-one"]), "old-one", { slug: "new-one" }, 409],
  ];
  for (const [{ post, moves }, from, body, status] of cases) {
    assert.equal((await post(from, body)).status, status, `${from} ${JSON.stringify(body)}`);
    assert.equal(moves(), 0);
  }
});
