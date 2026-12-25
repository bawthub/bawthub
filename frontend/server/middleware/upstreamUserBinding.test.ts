import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { buildContract, createContractSource, parseUpstreamContract, UpstreamContractUnavailable } from "../lib/identity/upstreamUserContract";
import { bindUpstreamUser } from "./upstreamUserBinding";

const q = (name: string) => ({ name, in: "query", schema: { type: "string" } });
const p = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });
const json = (schema: unknown) => ({ content: { "application/json": { schema } } });

const OPENAPI = {
  components: {
    schemas: {
      ChatSteerRequest: { type: "object", properties: { turn_id: {}, message: {}, bot_id: {}, user_id: {} }, additionalProperties: false },
      ItemPatch: { type: "object", properties: { text: {} }, additionalProperties: false },
      Base: { type: "object", properties: { user: {} } },
      SessionCreate: { allOf: [{ $ref: "#/components/schemas/Base" }, { type: "object", properties: { title: {} } }] },
    },
  },
  paths: {
    "/v1/chat/steer": { post: { requestBody: json({ $ref: "#/components/schemas/ChatSteerRequest" }) } },
    "/v1/sessions": { get: { parameters: [q("user")] }, post: { parameters: [q("user")], requestBody: json({ $ref: "#/components/schemas/SessionCreate" }) } },
    "/v1/sessions/search": { get: { parameters: [q("user"), q("query")] } },
    "/v1/sessions/{session_id}": { get: { parameters: [p("session_id")] } },
    "/v1/working-memory/{bot_id}/{user_id}": { get: { parameters: [p("bot_id"), p("user_id")] } },
    "/v1/working-memory/{bot_id}/{user_id}/{item_id}": {
      patch: { parameters: [p("bot_id"), p("user_id"), p("item_id")], requestBody: json({ $ref: "#/components/schemas/ItemPatch" }) },
    },
    "/v1/turn-logs": { get: { parameters: [q("user_id"), q("active_only")] } },
    "/v1/ws": { get: { parameters: [q("user"), q("config_only")] } },
    "/v1/bots": { get: {} },
    "/v1/system/events": { get: { parameters: [q("user_id"), q("after"), q("limit")] } },
    "/v1/inter-bot-deliveries": { post: { requestBody: json({ type: "object", properties: { target_bot_id: {}, author_entity_type: {}, author_entity_id: {}, message: {} } }) } },
    "/v1/inter-bot-deliveries/batch": { post: { requestBody: json({ type: "object", properties: { targets: {}, author_entity_type: {}, author_entity_id: {}, message: {} } }) } },
  },
};

test("contract parses query, path and $ref/allOf body carriers; most-literal route wins", () => {
  const contract = buildContract(parseUpstreamContract(OPENAPI));
  assert.deepEqual(contract.match("POST", "/v1/chat/steer")?.body, ["user_id"]);
  assert.deepEqual(contract.match("POST", "/v1/sessions")?.body, ["user"]);
  assert.deepEqual(contract.match("POST", "/v1/sessions")?.query, ["user"]);
  assert.deepEqual(contract.match("GET", "/v1/working-memory/b/alice")?.path, ["user_id"]);
  assert.equal(contract.match("GET", "/v1/sessions/search")?.template, "/v1/sessions/search");
  assert.equal(contract.match("HEAD", "/v1/bots")?.template, "/v1/bots");
  assert.equal(contract.match("DELETE", "/v1/bots"), null);
  assert.throws(() => parseUpstreamContract({}), /no paths/);
});

function harness(user: string | null, loader: () => Promise<unknown> = async () => OPENAPI, now: () => number = Date.now) {
  let loads = 0;
  const source = createContractSource(async () => { loads += 1; return loader(); }, now);
  const app = new Hono<AppEnv>();
  app.all("*", async (c) => {
    if (user) setRequestUser(c, { id: user, email: null, via: "picker" });
    const target = new URL(`http://app:8642${c.req.path.replace(/^\/x/, "")}${new URL(c.req.url).search}`);
    const raw = c.req.method === "GET" ? "" : await c.req.text();
    const options: RequestInit = { method: c.req.method, headers: { "Content-Type": "text/plain" }, ...(raw ? { body: raw } : {}) };
    const refused = await bindUpstreamUser(c, target, options, source);
    if (refused) return refused;
    return c.json({ url: target.toString(), body: options.body ?? null, headers: options.headers });
  });
  const send = async (method: string, path: string, body?: string) => {
    const response = await app.request(`/x${path}`, { method, ...(body !== undefined ? { body } : {}) });
    return { status: response.status, json: (await response.json()) as { url: string; body: string | null; headers: Record<string, string>; code?: string } };
  };
  return { send, loads: () => loads };
}

test("steer: omitted user_id is injected; a foreign one is a 403", async () => {
  const { send } = harness("alice");
  const ok = await send("POST", "/v1/chat/steer", '{"turn_id":"t","message":"m","bot_id":"b"}');
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.json.body!), { turn_id: "t", message: "m", bot_id: "b", user_id: "alice" });
  assert.equal(ok.json.headers["content-type"], "application/json");
  for (const body of ['{"user_id":"operator"}', '{"user":"operator"}', '{"userId":"operator"}', '{"user_id":7}', '{"user_id":["alice"]}']) {
    const refused = await send("POST", "/v1/chat/steer", body);
    assert.equal(refused.status, 403, body);
    assert.equal(refused.json.code, "user_mismatch");
  }
});

test("query carriers: foreign or duplicate users refused; declared, absent ones injected", async () => {
  const { send } = harness("alice");
  for (const query of ["user=operator", "user=alice&user=operator", "user_id=operator", "userId=operator"]) {
    assert.equal((await send("GET", `/v1/sessions?${query}`)).status, 403, query);
  }
  assert.equal(new URL((await send("GET", "/v1/sessions")).json.url).searchParams.get("user"), "alice");
  assert.equal(new URL((await send("GET", "/v1/turn-logs?active_only=true")).json.url).searchParams.get("user_id"), "alice");
  const undeclared = new URL((await send("GET", "/v1/bots")).json.url);
  assert.equal(undeclared.searchParams.has("user"), false, "undeclared fields are never added");
});

test("working memory: path user must match; a strict body is forwarded byte-identical", async () => {
  const { send } = harness("alice");
  assert.equal((await send("GET", "/v1/working-memory/byte/operator")).status, 403);
  assert.equal((await send("GET", "/v1/working-memory/byte/%61lice")).status, 200);
  const body = '{"text":  "keep my spacing"}';
  const patched = await send("PATCH", "/v1/working-memory/byte/alice/item-1", body);
  assert.equal(patched.status, 200);
  assert.equal(patched.json.body, body);
  assert.equal(patched.json.headers["Content-Type"], "text/plain", "unchanged bodies keep their headers");
});

test("body-user routes need a JSON object body", async () => {
  const { send } = harness("alice");
  for (const body of ["[]", "null", "{", '"x"']) assert.equal((await send("POST", "/v1/chat/steer", body)).status, 400, body);
  const empty = await send("POST", "/v1/sessions");
  assert.equal(empty.status, 200);
  assert.deepEqual(JSON.parse(empty.json.body!), { user: "alice" });
});

test("ws config_only is checked but never given a user scope", async () => {
  const { send } = harness("alice");
  assert.equal(new URL((await send("GET", "/v1/ws?config_only=true")).json.url).searchParams.has("user"), false);
  assert.equal((await send("GET", "/v1/ws?config_only=true&user=operator")).status, 403);
  assert.equal(new URL((await send("GET", "/v1/ws")).json.url).searchParams.get("user"), "alice");
});

test("ws row events: only a bound user's window reads them; a client never sets rows (TASK-3183)", async () => {
  const rows = async (user: string | null, path: string) =>
    new URL((await harness(user).send("GET", path)).json.url).searchParams.getAll("rows");
  assert.deepEqual(await rows("alice", "/v1/ws?user_id=alice&consumer_id=w"), ["true"]);
  assert.deepEqual(await rows("alice", "/v1/ws?config_only=true&consumer_id=w&rows=true"), []);
  // Unbound (sessions-off anonymous policy): naming a user never selects their rows.
  assert.deepEqual(await rows(null, "/v1/ws?user_id=alice&consumer_id=w"), []);
  assert.deepEqual(await rows(null, "/v1/ws?user_id=alice&consumer_id=w&rows=true&rows=1"), []);
  // codex r2 blocker 1: aliases FastAPI redirects to /v1/ws never keep a client flag.
  assert.deepEqual(await rows(null, "/v1/ws/?user_id=alice&consumer_id=w&rows=true"), []);
  assert.deepEqual(await rows(null, "/v1/ws//?user_id=alice&consumer_id=w&rows=true"), []);
});

test("unknown routes reload the schema at most once per 10s, then 404; an unloadable schema is a 503", async () => {
  let clock = 1_000_000;
  const known = harness("alice", async () => OPENAPI, () => clock);
  assert.equal((await known.send("GET", "/v1/bots")).status, 200);
  assert.equal((await known.send("GET", "/v1/nope")).status, 404);
  assert.equal(known.loads(), 1, "a miss right after a load does not reload");
  clock += 10_000;
  assert.equal((await known.send("GET", "/v1/nope")).status, 404);
  assert.equal(known.loads(), 2, "a miss after the window reloads once");
  assert.equal((await known.send("GET", "/v1/nope")).status, 404);
  assert.equal(known.loads(), 2);

  const down = harness("alice", async () => { throw new Error("llm-bawt down"); });
  const response = await down.send("GET", "/v1/bots");
  assert.equal(response.status, 503);
  assert.equal(response.json.code, "upstream_contract_unavailable");
});

test("tool-result is gone; profiles and user-less requests pass untouched", async () => {
  assert.equal((await harness("alice").send("POST", "/v1/chat/tool-result", "{}")).status, 410);
  assert.equal((await harness(null).send("POST", "/v1/chat/tool-result", "{}")).status, 410);
  const profiles = await harness("alice").send("PATCH", "/v1/profiles/user/bob", '{"user":"bob"}');
  assert.equal(profiles.json.body, '{"user":"bob"}');
  const anonymous = harness(null, async () => { throw new Error("must not load"); });
  const passed = await anonymous.send("POST", "/v1/chat/steer", '{"user_id":"whoever"}');
  assert.equal(passed.status, 200);
  assert.equal(passed.json.body, '{"user_id":"whoever"}');
});

test("the OpenAPI document passes for a signed-in user although it lists no route for itself", async () => {
  const spec = await harness("alice").send("GET", "/openapi.json");
  assert.equal(spec.status, 200);
});

test("matched routes are revalidated after 60s; an expired contract that can't reload fails closed (TASK-1337 r1 blocker 1)", async () => {
  let clock = 1_000_000;
  let schema: unknown = { paths: { "/v1/x": { get: {} } } };
  let loads = 0;
  const source = createContractSource(async () => {
    loads += 1;
    if (schema instanceof Error) throw schema;
    return schema;
  }, () => clock);
  assert.deepEqual((await source.resolve("GET", "/v1/x"))?.query, []);
  schema = { paths: { "/v1/x": { get: { parameters: [q("user_id")] } } } };
  clock += 59_000;
  assert.deepEqual((await source.resolve("GET", "/v1/x"))?.query, [], "still inside the max age");
  assert.equal(loads, 1);
  clock += 1_000;
  assert.deepEqual((await source.resolve("GET", "/v1/x"))?.query, ["user_id"], "the new carrier is enforced");
  assert.equal(loads, 2);

  schema = new Error("llm-bawt down");
  clock += 60_000;
  await assert.rejects(source.resolve("GET", "/v1/x"), UpstreamContractUnavailable);
  await assert.rejects(source.resolve("GET", "/v1/x"), UpstreamContractUnavailable, "a failed attempt does not refresh the age");
  schema = { paths: { "/v1/x": { get: { parameters: [q("user_id")] } } } };
  assert.deepEqual((await source.resolve("GET", "/v1/x"))?.query, ["user_id"]);
});

test("system events: user bound and injected; a foreign user is 403; no user is 401 (TASK-1745)", async () => {
  const { send } = harness("alice");
  const injected = new URL((await send("GET", "/v1/system/events?after=5&limit=50")).json.url);
  assert.equal(injected.searchParams.get("user_id"), "alice");
  assert.equal(injected.searchParams.get("after"), "5");
  const foreign = await send("GET", "/v1/system/events?user_id=bob");
  assert.equal(foreign.status, 403);
  assert.equal(foreign.json.code, "user_mismatch");
  const anonymous = await harness(null, async () => { throw new Error("must not load"); }).send("GET", "/v1/system/events?user_id=bob");
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.json.code, "user_required");
});

for (const [label, path, base] of [
  ["single", "/v1/inter-bot-deliveries", { target_bot_id: "vex", message: "m" }],
  ["batch", "/v1/inter-bot-deliveries/batch", { targets: { bots: ["vex", "al"] }, message: "m" }],
] as const) {
  test(`${label} delivery: a user author must be the request user; blank is filled; no other author passes (TASK-1437, TASK-4018)`, async () => {
    const { send } = harness("alice");
    const post = (extra: Record<string, unknown>) => send("POST", path, JSON.stringify({ ...base, ...extra }));
    for (const extra of [
      { author_entity_type: "user", author_entity_id: "operator" },
      { author_entity_type: " User ", author_entity_id: "operator" },
      { author_entity_type: "user", author_entity_id: 7 },
      { author_entity_type: "user", author_entity_id: ["alice"] },
    ]) {
      const refused = await post(extra);
      assert.equal(refused.status, 403, JSON.stringify(extra));
      assert.equal(refused.json.code, "user_mismatch");
    }
    const own = JSON.stringify({ ...base, author_entity_type: "user", author_entity_id: " alice " });
    const kept = await send("POST", path, own);
    assert.equal(kept.status, 200);
    assert.equal(kept.json.body, own, "a matching author is forwarded byte-identical");
    for (const blank of [{}, { author_entity_id: null }, { author_entity_id: "" }]) {
      const filled = await post({ author_entity_type: "user", ...blank });
      assert.equal(filled.status, 200);
      assert.equal(JSON.parse(filled.json.body!).author_entity_id, "alice");
      assert.equal(filled.json.headers["content-type"], "application/json");
    }
    for (const extra of [
      {}, { sender_bot_id: "vex" }, { author_entity_type: 7 },
      { author_entity_type: "bot", author_entity_id: "vex" },
      { author_entity_type: "bot", author_entity_id: "vex", owner_user_id: "operator" },
    ]) {
      const refused = await post(extra);
      assert.equal(refused.status, 403, JSON.stringify(extra));
      assert.equal(refused.json.code, "user_author_required");
    }
  });
}
