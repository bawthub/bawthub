import assert from "node:assert/strict";
import test from "node:test";
import { signedAudioPath, speakerAudioRoutes } from "./speaker-audio";

const SIG = "a".repeat(64);
const link = `/v1/uploads/ma_01ABC?v=original&exp=1900000000&sig=${SIG}`;

test("only a complete signed link has a backend path", () => {
  const path = (id: string, query: string) => signedAudioPath(id, new URLSearchParams(query));
  assert.equal(path("ma_01ABC", `v=original&exp=1900000000&sig=${SIG}`), link);
  for (const query of ["", "v=original", `v=original&exp=1900000000&sig=short`, `v=original&exp=soon&sig=${SIG}`,
    `v=original&exp=1900000000&sig=${SIG}&download=1`, `v=a&v=b&exp=1900000000&sig=${SIG}`]) {
    assert.equal(path("ma_01ABC", query), null, query);
  }
  assert.equal(path("../admin", `v=original&exp=1900000000&sig=${SIG}`), null);
});

test("audio is forwarded with its range and only safe headers", async (t) => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0],init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response("abc", { status: 206, headers: {
      "content-type": "audio/wav", "content-range": "bytes 0-2/9", "set-cookie": "session=1",
    } });
  });
  const reply = await speakerAudioRoutes.request(link, { headers: { range: "bytes=0-2", cookie: "session=1" } });
  assert.equal(reply.status, 206);
  assert.equal(await reply.text(), "abc");
  assert.equal(reply.headers.get("content-range"), "bytes 0-2/9");
  assert.equal(reply.headers.get("set-cookie"), null);
  const sent = calls.at(-1)!; // Finding the backend may probe it first.
  assert.ok(sent.url.endsWith(link));
  assert.deepEqual(sent.init?.headers, { range: "bytes=0-2" });
});

test("an unsigned request never reaches the backend, and a refusal stays a refusal", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("secret detail", { status: 403 }));
  assert.equal((await speakerAudioRoutes.request("/v1/uploads/ma_01ABC")).status, 404);
  assert.equal(fetchMock.mock.callCount(), 0);
  const refused = await speakerAudioRoutes.request(link);
  assert.equal(refused.status, 403);
  assert.doesNotMatch(await refused.text(), /secret/);
});
