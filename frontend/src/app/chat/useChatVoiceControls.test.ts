import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { providersFromHealth, ttsOwnersQueryOptions, ttsProvidersQueryOptions } from "./useChatVoiceControls";
import type { SystemHealthPayload } from "@/lib/systemHealth";

const URL_BASE = "http://tts.test";

function stubFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url.replace(URL_BASE, ""));
    return handler(url);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const healthy = (url: string) => url.includes("/v1/tts/providers")
  ? Response.json({ providers: [{ name: "pocket", healthy: true }] })
  : Response.json({ voices: [{ id: "pocket:a", provider: "pocket" }] });

type Child = { name: string; status: "ok" | "degraded" | "down"; reason: string | null; asleep?: boolean };
type Row = { slug: string; group: string; status: "ok" | "degraded" | "down"; children?: Child[] };

const verdict = (checks: Row[]): SystemHealthPayload => ({
  status: "ok",
  checkedAt: "2026-01-01T00:00:00.000Z",
  summary: { ok: checks.length, degraded: 0, down: 0 },
  checks: checks.map((c) => ({
    id: null, slug: c.slug, name: c.slug, group: c.group, kind: "http", critical: true,
    status: c.status, reason: null, since: null, latencyMs: null, ...(c.children ? { children: c.children } : {}),
  })),
}) as unknown as SystemHealthPayload;

const pipeline = (status: Row["status"], children?: Child[]): Row => ({ slug: "voice.pipeline", group: "Voice", status, children });

test("TASK-3208: provider health comes from the pushed verdict's tts.* children", () => {
  const health = verdict([
    pipeline("degraded", [
      { name: "stt", status: "ok", reason: null },
      { name: "tts", status: "ok", reason: null },
      { name: "tts.pocket", status: "ok", reason: null },
      { name: "tts.grok", status: "degraded", reason: "grok TTS not responding" },
      { name: "tts.moshi", status: "ok", reason: "Asleep; wakes on next use", asleep: true },
    ]),
    { slug: "tools.crawl4ai", group: "Tools", status: "down" },
  ]);
  // A failing non-default provider (Grok) reads offline from the frame alone.
  assert.deepEqual(providersFromHealth(health), [
    { name: "pocket", healthy: true },
    { name: "grok", healthy: false },
    // Asleep on purpose is ok and wakes on use; status alone decides, so
    // chat never differs from what the published verdict says.
    { name: "moshi", healthy: true },
  ]);
});

test("TASK-3208: a down pipeline means no healthy provider; no children means fall back", () => {
  assert.deepEqual(providersFromHealth(verdict([pipeline("down")])), []);
  // An older voice backend reports no provider children: the caller reads once.
  assert.equal(providersFromHealth(verdict([pipeline("ok", [{ name: "tts", status: "ok", reason: null }])])), null);
  assert.equal(providersFromHealth(verdict([])), null);
  assert.equal(providersFromHealth(undefined), null);
});

test("fallback provider read is shared, untimed, and off unless needed", async () => {
  const stub = stubFetch(healthy);
  const client = new QueryClient();
  try {
    assert.equal(ttsProvidersQueryOptions(URL_BASE, false).enabled, false);
    assert.equal(ttsProvidersQueryOptions("", true).enabled, false);
    const options = ttsProvidersQueryOptions(URL_BASE);
    assert.equal("refetchInterval" in options, false);
    assert.equal(options.staleTime, Infinity);
    // Engine, manual speaker, voice row and a second split pane.
    const observers = Array.from({ length: 4 }, () => new QueryObserver(client, options));
    await Promise.all(observers.map((observer) => new Promise<void>((resolve) => {
      const off = observer.subscribe((result) => { if (result.data) { off(); resolve(); } });
    })));
    assert.deepEqual(stub.calls, ["/v1/tts/providers"]);
    observers.forEach((observer) => observer.destroy());
  } finally {
    client.clear();
    stub.restore();
  }
});

test("a failed provider read reports no healthy providers instead of keeping the last result", async () => {
  let down = false;
  const stub = stubFetch((url) => down ? new Response("bad gateway", { status: 502 }) : healthy(url));
  const client = new QueryClient();
  try {
    const options = ttsProvidersQueryOptions(URL_BASE);
    assert.equal((await client.fetchQuery(options)).length, 1);
    down = true;
    await client.refetchQueries({ queryKey: options.queryKey });
    assert.deepEqual(client.getQueryData(options.queryKey), []);
  } finally {
    client.clear();
    stub.restore();
  }
});

test("TASK-3208: ownership is read once, and a resync invalidation re-reads it for an active observer", async () => {
  let empty = true;
  const stub = stubFetch((url) => empty ? Response.json({ voices: [] }) : healthy(url));
  const client = new QueryClient();
  try {
    const options = ttsOwnersQueryOptions(URL_BASE);
    assert.equal(options.staleTime, Infinity);
    assert.equal("refetchInterval" in options, false);
    const observer = new QueryObserver(client, options);
    const seen: unknown[] = [];
    const off = observer.subscribe((result) => { if (result.data) seen.push(result.data); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(stub.calls, ["/v1/tts/voices?only_available=false"]);
    // Backend recovered; the hook's app:resync handler invalidates (joining
    // any in-flight read), which re-reads although the cache is "fresh".
    empty = false;
    await client.invalidateQueries({ queryKey: options.queryKey }, { cancelRefetch: false });
    assert.equal(stub.calls.length, 2);
    assert.deepEqual(client.getQueryData(options.queryKey), [{ id: "pocket:a", provider: "pocket" }]);
    off();
    observer.destroy();
  } finally {
    client.clear();
    stub.restore();
  }
});
