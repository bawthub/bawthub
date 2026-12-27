import assert from "node:assert/strict";
import test from "node:test";
import { installGlobalFetchNotifier } from "./installGlobalFetchNotifier";
import { notifyRequestFailure, unreportedFailureCount } from "@/lib/notifications/notifyRequestFailure";

// Exercise the installed wrapper, not just the auth-probe classifier.
test("API failures trigger document login only when the auth probe redirects", async () => {
  const originalWindow = globalThis.window;
  const calls: string[] = [];
  let reloads = 0;
  let expired = false;
  let unreachable = false;
  const values = new Map<string, string>();
  const fakeWindow = {
    location: { origin: "https://app.bawthub.com", reload: () => { reloads++; } },
    sessionStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    },
    fetch: async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/chat/auth") {
        if (unreachable) throw new TypeError("Failed to fetch");
        return expired
          ? { type: "opaqueredirect", status: 0, ok: false } as Response
          : Response.json({ entity_id: "operator" });
      }
      if (url === "/api/down" || url.startsWith("https://elsewhere.example")) throw new TypeError("Failed to fetch");
      if (url === "/api/aborted") throw new DOMException("aborted", "AbortError");
      if (url === "/api/failure" && expired) throw new TypeError("Load failed");
      if (url === "/api/invalid") return Response.json({ detail: "invalid" }, { status: 400 });
      if (url === "/api/server-error") return Response.json({ detail: "upstream error" }, { status: 500 });
      if (url === "/api/rate-limited") return Response.json({}, { status: 429 });
      return Response.json({ ok: true });
    },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: fakeWindow });
  try {
    installGlobalFetchNotifier();
    assert.equal((await window.fetch("/api/invalid")).status, 400);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(reloads, 0);
    assert.equal(calls.filter((url) => url === "/api/chat/auth").length, 1);

    assert.equal((await window.fetch("/api/server-error")).status, 500);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(reloads, 0);
    assert.equal(calls.filter((url) => url === "/api/chat/auth").length, 2);

    assert.equal((await window.fetch("/api/rate-limited")).status, 429);
    assert.equal(calls.filter((url) => url === "/api/chat/auth").length, 2);

    // TASK-4264: the server answered the sign-in check, so there is no banner
    // and the caller reports its own failure.
    const blip = await window.fetch("/api/down").catch((e: unknown) => e);
    assert.equal(unreportedFailureCount([{ status: "rejected", reason: blip }]), 1);
    // TASK-2329: an unreachable backend gets the coalesced banner only; the
    // rethrown error is marked so callers and batch counts don't toast it again.
    unreachable = true;
    const down = await window.fetch("/api/down").catch((e: unknown) => e);
    assert.ok(down instanceof TypeError);
    assert.match(down.message, /^Couldn't reach BawtHub/);
    assert.equal((down.cause as Error).message, "Failed to fetch");
    await assert.rejects(window.fetch("https://elsewhere.example/api/x"), { message: "Failed to fetch" }, "another site's failure is left alone");
    assert.equal(notifyRequestFailure(down, "Couldn't save"), false);
    assert.equal(unreportedFailureCount([{ status: "rejected", reason: down }]), 0);
    unreachable = false;
    const aborted = await window.fetch("/api/aborted").catch((e: unknown) => e);
    assert.equal((aborted as Error).name, "AbortError");
    assert.equal(unreportedFailureCount([{ status: "rejected", reason: aborted }]), 1);

    expired = true;
    const ssoFailure = await window.fetch("/api/failure").catch((e: unknown) => e);
    assert.match((ssoFailure as Error).message, /^Couldn't reach BawtHub/);
    assert.equal(unreportedFailureCount([{ status: "rejected", reason: ssoFailure }]), 0);
    assert.equal(reloads, 1);
    assert.equal(calls.filter((url) => url === "/api/chat/auth").length, 5);

    await assert.rejects(window.fetch("/api/failure"), { message: /^Couldn't reach BawtHub/ });
    assert.equal(reloads, 1);
    assert.equal(calls.filter((url) => url === "/api/chat/auth").length, 5);
  } finally {
    Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
  }
});
