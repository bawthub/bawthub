import assert from "node:assert/strict";
import test from "node:test";
import { fetchNotifierSettled, installGlobalFetchNotifier } from "./installGlobalFetchNotifier";
import { isServerOutage, resetServerOutage } from "./serverOutage";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";

// TASK-3845: a voice preview refused with 503 read the reason, then aborted its
// own request. The notifier read its copy too late, got nothing, and announced
// that the whole server was restarting.
test("a caller that aborts after a 503 doesn't turn it into a server outage", async () => {
  const originalWindow = globalThis.window;
  let serverUp = true;
  const abortable = (body: string, signal: AbortSignal, late = false) => new Response(new ReadableStream({
    start(stream) {
      signal.addEventListener("abort", () => stream.error(new DOMException("aborted", "AbortError")));
      if (late) return;
      stream.enqueue(new TextEncoder().encode(body));
      stream.close();
    },
  }), { status: 503 });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: { origin: "https://app.example.com", reload: () => {} },
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      // Slower than the caller, as the sign-in probe is.
      if (url === "/api/chat/auth") { await new Promise((r) => setTimeout(r, 20)); if (!serverUp) throw new TypeError("Failed to fetch"); return Response.json({ entity_id: "operator" }); }
      if (url.startsWith("/api/gateway")) return new Response("<html>unavailable</html>", { status: 503 });
      return abortable('{"detail":"This voice needs a Moshi voice server"}', init!.signal!, url === "/api/late");
    },
  } });
  try {
    installGlobalFetchNotifier();
    for (const url of ["/api/refused", "/api/late"]) {
      const controller = new AbortController();
      const res = await window.fetch(url, { signal: controller.signal });
      if (url === "/api/refused") assert.match(await res.text(), /Moshi/);
      controller.abort();
      await fetchNotifierSettled();
      assert.equal(isServerOutage(), false, url);
    }
    // TASK-4264: the sign-in check answered, so the server is already back and
    // nothing may be asked again to clear a notice. The failures still show, once.
    const shown = () => useNotificationStore.getState().notifications.map((n) => n.dedupeKey);
    useNotificationStore.getState().clear();
    await Promise.all([window.fetch("/api/gateway"), window.fetch("/api/gateway/two")]);
    await fetchNotifierSettled();
    assert.equal(isServerOutage(), false, "the server answered since");
    assert.deepEqual(shown(), ["fetch-5xx:503"]);
    useNotificationStore.getState().clear();
    serverUp = false;
    await window.fetch("/api/gateway");
    await fetchNotifierSettled();
    assert.equal(isServerOutage(), true, "a real outage still shows");
    assert.deepEqual(shown(), ["server-outage"]);
  } finally {
    resetServerOutage();
    Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }
});
