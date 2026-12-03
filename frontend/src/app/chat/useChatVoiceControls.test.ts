import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { ttsHealthQueryOptions, type TtsHealth } from "./useChatVoiceControls";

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

test("every mounted consumer shares one provider-health probe", async () => {
  const stub = stubFetch(healthy);
  const client = new QueryClient();
  try {
    // Engine, manual speaker, voice row and a second split pane.
    const observers = Array.from({ length: 4 }, () => new QueryObserver(client, ttsHealthQueryOptions(URL_BASE)));
    const results = await Promise.all(observers.map((observer) => new Promise<TtsHealth>((resolve) => {
      const off = observer.subscribe((result) => {
        if (result.data) { off(); resolve(result.data); }
      });
    })));
    assert.deepEqual(stub.calls.sort(), ["/v1/tts/providers", "/v1/tts/voices?only_available=false"]);
    assert.deepEqual(results[3].providers, [{ name: "pocket", healthy: true }]);

    // A remount (chat switch) inside the stale window reuses the cached probe.
    const remount = new QueryObserver(client, ttsHealthQueryOptions(URL_BASE));
    const off = remount.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    off();
    assert.equal(stub.calls.length, 2);
    observers.forEach((observer) => observer.destroy());
  } finally {
    client.clear();
    stub.restore();
  }
});

test("a failed probe reports no healthy providers instead of keeping the last result", async () => {
  let down = false;
  const stub = stubFetch((url) => down ? new Response("bad gateway", { status: 502 }) : healthy(url));
  const client = new QueryClient();
  try {
    const options = ttsHealthQueryOptions(URL_BASE);
    assert.equal((await client.fetchQuery(options)).providers.length, 1);
    down = true;
    await client.refetchQueries({ queryKey: options.queryKey });
    assert.deepEqual(client.getQueryData<TtsHealth>(options.queryKey), { providers: [], voiceOwners: [] });

    stub.restore();
    globalThis.fetch = (async () => { throw new TypeError("network down"); }) as typeof fetch;
    await client.refetchQueries({ queryKey: options.queryKey });
    assert.deepEqual(client.getQueryData<TtsHealth>(options.queryKey), { providers: [], voiceOwners: [] });
  } finally {
    client.clear();
    stub.restore();
  }
});

test("health refreshes on resync, never on a timer, and is keyed by backend", () => {
  const options = ttsHealthQueryOptions(URL_BASE);
  assert.equal("refetchInterval" in options, false);
  assert.equal(options.refetchOnWindowFocus, true);
  assert.ok(options.staleTime > 0);
  assert.deepEqual(options.queryKey, ["chat-tts-health", URL_BASE]);
  assert.equal(ttsHealthQueryOptions("").enabled, false);
});

test("TASK-2740: a burst of health events across mounts probes once, joins in-flight, and leaves one trailing refresh", async () => {
  const { refreshTtsHealthOnEvent, resetTtsHealthEventCoalescing } = await import("./useChatVoiceControls");
  resetTtsHealthEventCoalescing();
  const calls: Array<{ cancelRefetch?: boolean }> = [];
  const client = { invalidateQueries: async (_f: unknown, o?: { cancelRefetch?: boolean }) => { calls.push(o ?? {}); } };
  const t0 = Date.now();
  // Six mounted instances hear the same event, then the verdict flaps twice.
  const results = [0, 0, 0, 0, 0, 0, 1000, 2000].map((dt) => refreshTtsHealthOnEvent(client as never, t0 + dt));
  assert.deepEqual(results, ["now", "trailing", "coalesced", "coalesced", "coalesced", "coalesced", "coalesced", "coalesced"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cancelRefetch, false);
  resetTtsHealthEventCoalescing();
});
