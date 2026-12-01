import assert from "node:assert/strict";
import test from "node:test";
import { createAdminGatesClient, GatesUnavailable } from "./adminGates";
import { ServiceTokenError } from "./serviceToken";

const TOKEN = "fixture-service-token-0123456789abcdef";

function client(options: { token?: () => string | null; reply?: () => Promise<Response> } = {}) {
  const requests: { url: string; init: RequestInit }[] = [];
  const gates = createAdminGatesClient({
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return options.reply ? options.reply() : Response.json({ freeze: {} }, { status: 201 });
    },
    baseUrl: async () => "http://llm.test",
    token: options.token ?? (() => TOKEN),
  });
  return { gates, requests };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof GatesUnavailable, String(err));
    return err.code;
  }
  assert.fail("expected GatesUnavailable");
}

test("sends the service bearer and llm-bawt's field names", async () => {
  const { gates, requests } = client();
  const reply = await gates.freeze({ actor: "operator-1", reason: "deploy", ttlSeconds: 300 });
  assert.deepEqual(reply, { status: 201, body: { freeze: {} } });
  await gates.thaw(7, { actor: "operator-1", override: true });
  await gates.status();
  assert.deepEqual(requests.map((r) => [r.init.method, r.url]), [
    ["POST", "http://llm.test/v1/admin/gates"],
    ["POST", "http://llm.test/v1/admin/gates/7/thaw"],
    ["GET", "http://llm.test/v1/admin/gates"],
  ]);
  assert.equal((requests[0].init.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(String(requests[0].init.body)), { actor: "operator-1", reason: "deploy", ttl_seconds: 300 });
  assert.deepEqual(JSON.parse(String(requests[1].init.body)), { actor: "operator-1", override: true });
  assert.equal(requests[2].init.body, undefined);
});

test("no usable token fails closed without calling llm-bawt", async () => {
  const none = client({ token: () => null });
  assert.equal(await code(none.gates.status()), "service_token_unconfigured");
  const broken = client({ token: () => { throw new ServiceTokenError("unreadable"); } });
  assert.equal(await code(broken.gates.status()), "service_token_invalid");
  assert.equal(none.requests.length + broken.requests.length, 0);
});

test("an upstream 401, 5xx, network error or non-JSON body is GatesUnavailable", async () => {
  const cases: [() => Promise<Response>, string][] = [
    [async () => Response.json({ detail: "bad token" }, { status: 401 }), "service_token_rejected"],
    [async () => Response.json({ detail: "gates_unavailable" }, { status: 503 }), "gates_unavailable"],
    [async () => Response.json({ detail: "service_token_unconfigured" }, { status: 503 }), "service_token_unconfigured"],
    [async () => Response.json({ detail: "anything" }, { status: 500 }), "gates_unreachable"],
    [async () => { throw new TypeError("fetch failed"); }, "gates_unreachable"],
    [async () => new Response("<html>", { status: 200 }), "gates_bad_response"],
  ];
  for (const [reply, expected] of cases) {
    assert.equal(await code(client({ reply }).gates.status()), expected);
  }
});

test("4xx answers other than 401 come back for the route to map", async () => {
  const { gates } = client({ reply: async () => Response.json({ detail: "not_owner" }, { status: 403 }) });
  assert.deepEqual(await gates.thaw(7, { actor: "a", override: false }), { status: 403, body: { detail: "not_owner" } });
});

test("a 404 comes back even without a JSON body: an older llm-bawt has no gates route", async () => {
  const bare = client({ reply: async () => new Response("Not Found", { status: 404 }) });
  assert.deepEqual(await bare.gates.status(), { status: 404, body: null });
  const json = client({ reply: async () => Response.json({ detail: "Not Found" }, { status: 404 }) });
  assert.deepEqual(await json.gates.status(), { status: 404, body: { detail: "Not Found" } });
});
