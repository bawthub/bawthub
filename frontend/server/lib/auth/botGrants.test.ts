import assert from "node:assert/strict";
import test from "node:test";
import { createBotGrantsClient, GrantsUnavailable } from "./botGrants";

const TOKEN = "fixture-service-token-0123456789abcdef";

function client(reply?: () => Promise<Response>, token: () => string | null = () => TOKEN) {
  const requests: { url: string; init: RequestInit }[] = [];
  const grants = createBotGrantsClient({
    fetch: async (url, init) => {
      requests.push({ url: String(url), init: init ?? {} });
      return reply ? reply() : Response.json({ data: [] });
    },
    baseUrl: async () => "http://llm.test",
    token,
  });
  return { grants, requests };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof GrantsUnavailable, String(err));
    return err.code;
  }
  assert.fail("expected GrantsUnavailable");
}

test("lists and writes grants with the service bearer and llm-bawt's paths", async () => {
  const { grants, requests } = client();
  await grants.list();
  await grants.set("approve_ops", "some bot", { granted: true, reason: "ordained", actor: "operator-1" });
  assert.deepEqual(requests.map((r) => [r.init.method, r.url]), [
    ["GET", "http://llm.test/v1/bot-grants"],
    ["PUT", "http://llm.test/v1/bot-grants/approve_ops/bots/some%20bot"],
  ]);
  assert.equal((requests[1].init.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(String(requests[1].init.body)), { granted: true, reason: "ordained", actor: "operator-1" });
});

test("failures to reach a usable answer are GrantsUnavailable with the grant codes", async () => {
  const none = client(undefined, () => null);
  assert.equal(await code(none.grants.list()), "service_token_unconfigured");
  assert.equal(none.requests.length, 0);
  const cases: [() => Promise<Response>, string][] = [
    [async () => Response.json({ detail: "unauthorized" }, { status: 401 }), "service_token_rejected"],
    [async () => Response.json({ detail: "service_token_unconfigured" }, { status: 503 }), "service_token_unconfigured"],
    [async () => Response.json({ detail: "gates_unavailable" }, { status: 503 }), "grants_unreachable"],
    [async () => { throw new TypeError("fetch failed"); }, "grants_unreachable"],
    [async () => new Response("<html>", { status: 200 }), "grants_bad_response"],
  ];
  for (const [reply, expected] of cases) assert.equal(await code(client(reply).grants.list()), expected);
});

test("a refusal comes back for the route to map", async () => {
  const body = { detail: { code: "self_grant_refused", message: "a bot can't change its own grants" } };
  const { grants } = client(async () => Response.json(body, { status: 403 }));
  assert.deepEqual(await grants.set("approve_ops", "b", { granted: true, reason: "r", actor: "a" }), { status: 403, body });
});
