import assert from "node:assert/strict";
import test from "node:test";
import { cloneRepo } from "./api";

test("cloneRepo posts optional folder and branch and returns the automatically tracked row", async (t) => {
  const repo = { id: "new", name: "project", path: "project" };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ repo }, { status: 201 });
  });
  const input = { url: "https://github.com/org/project", name: "project", branch: "main" };
  assert.deepEqual(await cloneRepo(input), { repo });
  assert.deepEqual(calls.map((call) => call.url), ["/api/repos/clone", "/api/repos/work/refresh"], "the new repository is read right away");
  assert.equal(calls[0].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), input);
});

test("cloneRepo exposes the safe proxy error for recovery", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Use Browse folders to recover." }, { status: 502 }));
  await assert.rejects(cloneRepo({ url: "https://github.com/org/project" }), /Browse folders/);
});
