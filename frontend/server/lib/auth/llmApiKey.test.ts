import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LLM_API_KEY_HEADER, llmOrigins, readLlmApiKey, withLlmApiKey } from "./llmApiKey";

function recorder() {
  const calls: { url: string; headers: Headers }[] = [];
  const inner = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)) });
    return new Response("ok");
  }) as typeof fetch;
  return { calls, inner };
}

const origins = llmOrigins({ BAWTHUB_LLM_URL: "http://app:8642" });

describe("withLlmApiKey", () => {
  it("adds the key to llm-bawt requests, keeping existing headers", async () => {
    const { calls, inner } = recorder();
    const f = withLlmApiKey(inner, origins, () => "k1");
    await f("http://app:8642/v1/chat/completions", { headers: { "Content-Type": "application/json" } });
    await f(new URL("http://host.docker.internal:8642/v1/bots"));
    await f(new Request("http://127.0.0.1:8642/v1/ws"));
    assert.deepEqual(calls.map((c) => c.headers.get(LLM_API_KEY_HEADER)), ["k1", "k1", "k1"]);
    assert.equal(calls[0].headers.get("content-type"), "application/json");
  });

  it("never sends the key to other origins", async () => {
    const { calls, inner } = recorder();
    const f = withLlmApiKey(inner, origins, () => "k1");
    await f("https://api.openai.com/v1/x");
    await f("http://app:8001/mcp");
    assert.equal(calls.every((c) => !c.headers.has(LLM_API_KEY_HEADER)), true);
  });

  it("does not replace a caller-set key and adds nothing without a key", async () => {
    const { calls, inner } = recorder();
    await withLlmApiKey(inner, origins, () => "k1")("http://app:8642/v1/x", { headers: { [LLM_API_KEY_HEADER]: "mine" } });
    await withLlmApiKey(inner, origins, () => null)("http://app:8642/v1/x");
    assert.equal(calls[0].headers.get(LLM_API_KEY_HEADER), "mine");
    assert.equal(calls[1].headers.has(LLM_API_KEY_HEADER), false);
  });
});

describe("readLlmApiKey", () => {
  it("re-reads the file, trims it and treats missing or empty as no key", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "llmkey-"));
    const file = path.join(dir, "key");
    const env = { LLM_BAWT_API_KEY_FILE: file };
    assert.equal(readLlmApiKey(env), null);
    writeFileSync(file, "a\n");
    assert.equal(readLlmApiKey(env), "a");
    writeFileSync(file, "b");
    assert.equal(readLlmApiKey(env), "b");
    writeFileSync(file, "  ");
    assert.equal(readLlmApiKey(env), null);
    assert.equal(readLlmApiKey({}), null);
  });
});

describe("withLlmApiKey redirects", () => {
  function redirecting(map: Record<string, { status: number; location?: string }>) {
    const calls: { url: string; key: string | null; redirect?: string; method?: string }[] = [];
    const inner = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, key: headers.get(LLM_API_KEY_HEADER), redirect: init?.redirect, method: init?.method });
      const hop = map[url];
      if (hop) return new Response(null, { status: hop.status, headers: hop.location ? { location: hop.location } : {} });
      return new Response("done");
    }) as typeof fetch;
    return { calls, inner };
  }

  it("refuses a hop away from llm-bawt and never sends the key there", async () => {
    const { calls, inner } = redirecting({ "http://app:8642/v1/x": { status: 302, location: "https://evil.example/steal" } });
    const f = withLlmApiKey(inner, origins, () => "k1");
    await assert.rejects(() => f("http://app:8642/v1/x"), /redirect away from llm-bawt refused/);
    assert.deepEqual(calls.map((c) => c.url), ["http://app:8642/v1/x"]);
    assert.equal(calls[0].redirect, "manual");
  });

  it("follows llm-bawt-to-llm-bawt hops with the key and 303 becomes GET", async () => {
    const { calls, inner } = redirecting({ "http://app:8642/v1/a": { status: 303, location: "/v1/b" } });
    const f = withLlmApiKey(inner, origins, () => "k1");
    const res = await f("http://app:8642/v1/a", { method: "POST", body: "{}" });
    assert.equal(await res.text(), "done");
    assert.deepEqual(calls.map((c) => [c.url, c.key, c.method]), [["http://app:8642/v1/a", "k1", "POST"], ["http://app:8642/v1/b", "k1", "GET"]]);
  });

  it("returns the redirect itself when the caller asked for manual", async () => {
    const { inner } = redirecting({ "http://app:8642/v1/x": { status: 302, location: "https://evil.example/" } });
    const res = await withLlmApiKey(inner, origins, () => "k1")("http://app:8642/v1/x", { redirect: "manual" });
    assert.equal(res.status, 302);
  });
});

describe("withLlmApiKey caller-set keys and Request options", () => {
  it("guards a caller-set key's redirects too, even with no key file", async () => {
    const calls: string[] = [];
    const inner = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      calls.push(`${String(input)} ${new Headers(init?.headers).get(LLM_API_KEY_HEADER)} ${init?.redirect}`);
      return new Response(null, { status: 302, headers: { location: "https://evil.example/" } });
    }) as typeof fetch;
    const f = withLlmApiKey(inner, origins, () => null);
    await assert.rejects(() => f("http://app:8642/v1/x", { headers: { [LLM_API_KEY_HEADER]: "mine" } }), /refused/);
    assert.deepEqual(calls, ["http://app:8642/v1/x mine manual"]);
  });

  it("keeps a Request's own redirect mode", async () => {
    const inner = (async () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } })) as typeof fetch;
    const res = await withLlmApiKey(inner, origins, () => "k1")(new Request("http://app:8642/v1/x", { redirect: "manual" }));
    assert.equal(res.status, 302);
  });
});

describe("server entrypoint install order", () => {
  it("installs the key wrapper before any module that could capture fetch at load", () => {
    // Default dependency objects (timeline, task context) bind `fetch` when their
    // module evaluates; index.ts's body runs after all its imports, too late.
    const source = readFileSync(path.join(import.meta.dirname, "../../index.ts"), "utf8");
    const imports = [...source.matchAll(/^import\s+(?:[^"']*from\s+)?["']([^"']+)["']/gm)].map((m) => m[1]);
    // TASK-2842: secret files load before anything reads DATABASE_URL.
    assert.deepEqual(imports.slice(0, 2), ["./lib/loadSecretFiles", "./devPrismaPreflight"]);
    const keyAt = imports.indexOf("./installLlmApiKey");
    assert.ok(keyAt > 0, "installLlmApiKey is imported");
    // Only side-effect setup modules that capture no fetch may precede the wrapper.
    const fetchFree = new Set(["./lib/loadSecretFiles", "./devPrismaPreflight", "./installHttpDispatcher", "./devCrashRestart"]);
    assert.deepEqual(imports.slice(0, keyAt).filter((m) => !fetchFree.has(m)), []);
  });
});
