import assert from "node:assert/strict";
import test from "node:test";
import {
  NameServiceFailure, createNameServiceClient, normaliseServiceUrl, parseConnection, parseNameList,
} from "./nameService";

const token = "t".repeat(40);
const id = `i-${"a".repeat(32)}`;
const list = {
  suffix: "names.example.net", enrollment: "open", capacity: 20, count: 1,
  names: [{ id, name: `alex.names.example.net`, aliases: [], status: "active", created: 1, seen: 2, country: "US", ip: "10.0.0.2", reason: null, changed: null }],
};

function client(answer: (url: string, init: RequestInit) => Response, stored: string | null = JSON.stringify({ url: "https://names.example.net", token })) {
  const calls: { url: string; init: RequestInit }[] = [];
  const writes: string[] = [];
  const service = createNameServiceClient({
    fetch: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return answer(url, init); }) as typeof fetch,
    read: async () => stored,
    write: async (value) => { writes.push(value); stored = value; },
  });
  return { service, calls, writes };
}

test("the service address must be a bare https origin", () => {
  assert.equal(normaliseServiceUrl("https://names.example.net/"), "https://names.example.net");
  for (const bad of ["http://names.example.net", "https://u:p@names.example.net", "https://names.example.net/x", "https://x?y=1", "nope", 7]) {
    assert.equal(normaliseServiceUrl(bad), null);
  }
  assert.equal(parseConnection(JSON.stringify({ url: "https://a.example", token: "short" })), null);
  assert.equal(parseConnection("not json"), null);
});

test("connect checks the token against the service before storing it", async () => {
  const rejected = client(() => Response.json({ error: "not_found" }, { status: 404 }), null);
  await assert.rejects(rejected.service.connect({ url: "https://names.example.net", token }),
    (err: unknown) => err instanceof NameServiceFailure && err.code === "rejected");
  assert.deepEqual(rejected.writes, []);

  const ok = client(() => Response.json(list), null);
  await ok.service.connect({ url: "https://names.example.net/", token });
  assert.deepEqual(JSON.parse(ok.writes[0]), { url: "https://names.example.net", token });
  assert.equal(ok.calls[0].url, "https://names.example.net/v1/admin/names");
  assert.equal((ok.calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${token}`);
  await assert.rejects(ok.service.connect({ url: "https://names.example.net", token: "short" }),
    (err: unknown) => err instanceof NameServiceFailure && err.code === "invalid");
});

test("list parses the service's answer and refuses a malformed one", async () => {
  assert.deepEqual((await client(() => Response.json(list)).service.list()).names[0].name, "alex.names.example.net");
  assert.equal(parseNameList({ ...list, names: [{ ...list.names[0], id: "../x" }] }), null);
  await assert.rejects(client(() => Response.json({ nope: 1 })).service.list(),
    (err: unknown) => err instanceof NameServiceFailure && err.code === "bad_response");
  await assert.rejects(client(() => Response.json(list), null).service.list(),
    (err: unknown) => err instanceof NameServiceFailure && err.code === "not_connected");
});

test("suspend, restore and delete call the admin routes; an unknown id never leaves the server", async () => {
  const { service, calls } = client(() => Response.json({ ok: true }));
  await service.suspend(id, "Impersonation");
  await service.restore(id);
  await service.remove(id, "Owner asked");
  assert.deepEqual(calls.map((c) => [c.init.method, c.url.replace("https://names.example.net", ""), c.init.body ?? null]), [
    ["POST", `/v1/admin/names/${id}/suspend`, JSON.stringify({ reason: "Impersonation" })],
    ["POST", `/v1/admin/names/${id}/unsuspend`, null],
    ["DELETE", `/v1/admin/names/${id}`, JSON.stringify({ reason: "Owner asked" })],
  ]);
  await assert.rejects(service.suspend("../../policy", "x"), (err: unknown) => err instanceof NameServiceFailure && err.code === "not_found");
  assert.equal(calls.length, 3);
  const gone = client(() => Response.json({ error: "not_found" }, { status: 404 }));
  await assert.rejects(gone.service.restore(id), (err: unknown) => err instanceof NameServiceFailure && err.code === "not_found");
});
