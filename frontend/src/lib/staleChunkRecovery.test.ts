import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  FOLLOWUP_BACKOFF_MS,
  PROBE_TIMEOUT_MS,
  READY_WAIT_MS,
  RELOAD_GUARD_MS,
  RELOAD_KEY,
  failedModuleUrl,
  isChunkLoadError,
  recoverFromStaleChunk,
  resetStaleChunkRecoveryForTests,
  type RecoveryDeps,
} from "./staleChunkRecovery";

const ORIGIN = "https://dev.example.test";
const MODULE = `${ORIGIN}/src/app/(app)/AppLayoutClient.tsx`;
const chunkError = new TypeError(`Failed to fetch dynamically imported module: ${MODULE}`);

/** Fake browser: virtual clock, scripted fetch statuses (or "down"), reload counter. */
type Scripted = number | "down" | "hang";

function harness(responses: Scripted[] | ((url: string) => Scripted) = [200]) {
  const store = new Map<string, string>();
  const state = { clock: 1_000_000, reloads: 0, fetched: [] as string[], reloadedAt: [] as number[], aborted: 0 };
  let i = 0;
  let resolveReload!: () => void;
  const reloaded = new Promise<void>((resolve) => (resolveReload = resolve));
  const deps: RecoveryDeps = {
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
    now: () => state.clock,
    fetch: (url, signal) => {
      state.fetched.push(url);
      const r = typeof responses === "function" ? responses(url) : responses[Math.min(i, responses.length - 1)];
      i += 1;
      if (r === "down") return Promise.reject(new TypeError("Failed to fetch"));
      if (r === "hang") {
        // Connected but no response headers, ever — settles only when aborted.
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            state.aborted += 1;
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      }
      return Promise.resolve({ status: r });
    },
    sleep: async (ms) => {
      state.clock += ms;
    },
    reload: () => {
      state.reloads += 1;
      state.reloadedAt.push(state.clock);
      resolveReload();
    },
    origin: ORIGIN,
    pageUrl: `${ORIGIN}/chat/snark`,
  };
  return { deps, state, store, reloaded };
}

beforeEach(() => resetStaleChunkRecoveryForTests());

test("recognizes chunk-load failures across browsers and nothing else", () => {
  assert.ok(isChunkLoadError(chunkError));
  assert.ok(isChunkLoadError(new TypeError("Importing a module script failed.")));
  assert.ok(isChunkLoadError(new Error("error loading dynamically imported module")));
  assert.ok(isChunkLoadError(new Error("Unable to preload CSS for /assets/x.css")));
  assert.equal(isChunkLoadError(new TypeError("Cannot read properties of undefined")), false);
  assert.equal(isChunkLoadError(null), false);
});

test("extracts only a same-origin failed module URL", () => {
  assert.equal(failedModuleUrl(chunkError, ORIGIN), MODULE);
  assert.equal(failedModuleUrl(new Error("Failed to fetch dynamically imported module: https://cdn.other/x.js"), ORIGIN), null);
  assert.equal(failedModuleUrl(new Error("Importing a module script failed."), ORIGIN), null);
});

test("a stale chunk with the server up reloads once, right away", async () => {
  const { deps, state, store, reloaded } = harness([200]);
  assert.equal(recoverFromStaleChunk(chunkError, deps), true);
  await reloaded;
  assert.equal(state.reloads, 1);
  assert.deepEqual(state.fetched, [deps.pageUrl, MODULE], "probes the page and the failed module");
  assert.deepEqual(JSON.parse(store.get(RELOAD_KEY) ?? "null"), {
    at: state.reloadedAt[0], modulePath: new URL(MODULE).pathname, followup: false,
  });
});

test("a restarting dev server: waits until it answers, then reloads (no reload into the outage)", async () => {
  // Page probe fails while the server is down / behind a 502, then answers.
  const { deps, state, reloaded } = harness(["down", "down", 502, 200, 200]);
  const start = state.clock;
  assert.equal(recoverFromStaleChunk(chunkError, deps), true);
  await reloaded;
  assert.equal(state.reloads, 1);
  assert.ok(state.reloadedAt[0] > start, "reload waited for the server");
  assert.equal(state.fetched.filter((u) => u === deps.pageUrl).length, 4);
});

test("a chunk gone for good (404 while the server is up) still gets its one reload", async () => {
  const { deps, state, reloaded } = harness([200, 404]);
  recoverFromStaleChunk(chunkError, deps);
  await reloaded;
  assert.equal(state.reloads, 1);
});

test("the wait is bounded: a server that never answers is reloaded after READY_WAIT_MS", async () => {
  const { deps, state, reloaded } = harness(["down"]);
  const start = state.clock;
  recoverFromStaleChunk(chunkError, deps);
  await reloaded;
  assert.equal(state.reloads, 1);
  assert.ok(state.reloadedAt[0] - start >= READY_WAIT_MS);
  assert.ok(state.reloadedAt[0] - start < READY_WAIT_MS + 5_000);
});

test("no loop: a failure right after our reload is refused so the error UI shows", async () => {
  const { deps, state, reloaded } = harness([200]);
  recoverFromStaleChunk(chunkError, deps);
  await reloaded;
  resetStaleChunkRecoveryForTests(); // the reload starts a fresh page
  state.clock += 2_000;
  assert.equal(recoverFromStaleChunk(chunkError, deps), false);
  assert.equal(state.reloads, 1);
});

const secondModule = `${ORIGIN}/assets/chat-layout-B.js`;
const secondError = new TypeError(`Failed to fetch dynamically imported module: ${secondModule}`);

test("a different module on the reloaded document gets one backed-off follow-up", async () => {
  const { deps, state, store, reloaded } = harness([200]);
  assert.equal(recoverFromStaleChunk(chunkError, deps), true);
  await reloaded;
  resetStaleChunkRecoveryForTests();
  const delayStart = state.clock;
  assert.equal(recoverFromStaleChunk(secondError, deps), true);
  assert.equal(JSON.parse(store.get(RELOAD_KEY) ?? "null").followup, true);
  assert.equal(recoverFromStaleChunk(secondError, deps), true, "same document shares the pending retry");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(state.reloads, 2);
  assert.ok(state.reloadedAt[1] - delayStart >= FOLLOWUP_BACKOFF_MS);
  assert.deepEqual(state.fetched, [deps.pageUrl, MODULE, deps.pageUrl, secondModule]);
  resetStaleChunkRecoveryForTests();
  assert.equal(recoverFromStaleChunk(new Error(`ChunkLoadError: ${ORIGIN}/assets/third.js`), deps), false);
  assert.equal(state.reloads, 2);
});

test("the second attempt requires a distinct path and an identified same-origin URL", async () => {
  const { deps, state, store, reloaded } = harness([200]);
  recoverFromStaleChunk(new Error(`ChunkLoadError: ${MODULE}?revision=first#private`), deps);
  await reloaded;
  assert.equal(JSON.parse(store.get(RELOAD_KEY) ?? "null").modulePath, new URL(MODULE).pathname);
  resetStaleChunkRecoveryForTests();
  for (const error of [new Error(`ChunkLoadError: ${MODULE}?revision=second`),
    new Error("ChunkLoadError: https://cdn.example.test/assets/other.js"),
    new Error("Importing a module script failed.")]) {
    assert.equal(recoverFromStaleChunk(error, deps), false);
  }
  assert.equal(state.reloads, 1);
});

test("a legacy numeric marker or an unwritable budget cannot grant a follow-up", async () => {
  const { deps, state, store, reloaded } = harness([200]);
  store.set(RELOAD_KEY, String(state.clock));
  assert.equal(recoverFromStaleChunk(secondError, deps), false);
  store.delete(RELOAD_KEY);
  recoverFromStaleChunk(chunkError, deps);
  await reloaded;
  resetStaleChunkRecoveryForTests();
  deps.storage = { getItem: (key) => store.get(key) ?? null,
    setItem: () => { throw new Error("storage failed"); } };
  assert.equal(recoverFromStaleChunk(secondError, deps), false);
  assert.equal(state.reloads, 1);
});

test("a later, unrelated restart is allowed to recover again", async () => {
  const { deps, state, reloaded } = harness([200]);
  recoverFromStaleChunk(chunkError, deps);
  await reloaded;
  resetStaleChunkRecoveryForTests();
  state.clock += RELOAD_GUARD_MS + 1;
  assert.equal(recoverFromStaleChunk(chunkError, deps), true);
});

test("concurrent failures (preloadError + boundary) share one pending reload", async () => {
  const { deps, state, reloaded } = harness([200]);
  assert.equal(recoverFromStaleChunk(chunkError, deps), true);
  assert.equal(recoverFromStaleChunk(chunkError, deps), true);
  await reloaded;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(state.reloads, 1);
});

test("a page probe that never gets a response is aborted and can't hold recovery open", async () => {
  const { deps, state, reloaded } = harness(["hang"]);
  const start = state.clock;
  recoverFromStaleChunk(chunkError, deps);
  await reloaded;
  assert.equal(state.reloads, 1);
  assert.ok(state.reloadedAt[0] - start >= READY_WAIT_MS);
  assert.ok(state.reloadedAt[0] - start <= READY_WAIT_MS + 3_000 + 2 * PROBE_TIMEOUT_MS);
  assert.equal(state.aborted, state.fetched.length, "every stalled probe was aborted");
});

test("a module probe that never gets a response is aborted and the reload still happens once", async () => {
  const { deps, state, reloaded } = harness((url) => (url === MODULE ? "hang" : 200));
  const start = state.clock;
  recoverFromStaleChunk(chunkError, deps);
  await reloaded;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(state.reloads, 1);
  assert.ok(state.reloadedAt[0] - start <= READY_WAIT_MS + 3_000 + 2 * PROBE_TIMEOUT_MS);
  assert.ok(state.aborted > 0);
  assert.equal(state.aborted, state.fetched.filter((u) => u === MODULE).length);
});
