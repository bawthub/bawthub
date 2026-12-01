import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { cloneRepo, workspaceProvenanceQueryOptions } from "./api";

test("provenance is a refreshable snapshot, not a scan on every status fingerprint", async () => {
  const previousFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return new Response(JSON.stringify({ statusFingerprint: "fp-1", files: [] }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    const first = workspaceProvenanceQueryOptions(true, "fp-1", "operator");
    const changed = workspaceProvenanceQueryOptions(true, "fp-2", "operator");
    assert.deepEqual(first.queryKey, changed.queryKey);
    assert.equal(first.refetchInterval, false);
    assert.equal(first.refetchOnWindowFocus, false);
    assert.equal(first.staleTime, Infinity);
    await client.fetchQuery(first);
    await client.fetchQuery(changed);
    assert.equal(requests, 1);
    await client.invalidateQueries({ queryKey: first.queryKey });
    await client.fetchQuery(changed);
    assert.equal(requests, 2);
    assert.equal(workspaceProvenanceQueryOptions(true, "fp-1", "other").queryKey.at(-1), "other");
  } finally {
    client.clear();
    globalThis.fetch = previousFetch;
  }
});

test("cloneRepo posts optional folder and branch and returns the automatically tracked row", async (t) => {
  const repo = { id: "new", name: "project", path: "project" };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ repo }, { status: 201 });
  });
  const input = { url: "https://github.com/org/project", name: "project", branch: "main" };
  assert.deepEqual(await cloneRepo(input), { repo });
  assert.equal(calls[0].url, "/api/repos/clone");
  assert.equal(calls[0].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), input);
});

test("cloneRepo exposes the safe proxy error for recovery", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Use Browse folders to recover." }, { status: 502 }));
  await assert.rejects(cloneRepo({ url: "https://github.com/org/project" }), /Browse folders/);
});
