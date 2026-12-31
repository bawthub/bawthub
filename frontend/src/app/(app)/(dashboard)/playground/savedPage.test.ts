import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { Window } from "happy-dom";
import { createContext, runInContext } from "node:vm";
import { CAPTURE_LISTENER, CAPTURE_REQUEST, REMEMBER_VIEWER } from "@/lib/pageCapture/listener";
import { withScrollBridge } from "./api";

for (const declaration of ["var parent = p => p", "function parent(p) { return p; }"]) {
  test(`the viewer survives a classic script declaring ${declaration}`, () => {
    const messages: Said[] = [];
    const parent = { postMessage: (message: Said) => messages.push(message) };
    const listeners: ((e: object) => void)[] = [];
    const context = createContext({ parent, __name: (fn: unknown) => fn,
      addEventListener: (type: string, fn: (e: object) => void) => { if (type === "message") listeners.push(fn); },
      document: { createElement: () => ({ remove() {} }), documentElement: { append() {} } },
    });
    runInContext("window = this", context);
    const html = withFrameStorage(withScrollBridge(`<script>${declaration}</script>`, null), [], 1000);
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    runInContext(scripts[0], context);
    // Only the viewer bootstrap needs to run here, not the browser's history hooks.
    assert.ok(scripts[1].startsWith(REMEMBER_VIEWER));
    runInContext(REMEMBER_VIEWER, context);
    runInContext(scripts[2], context);
    assert.equal(runInContext("window.parent(7)", context), 7);
    runInContext("localStorage.setItem('draft','hello')", context);
    assert.equal(messages.at(-1)?.value, "hello");
    runInContext(CAPTURE_LISTENER.replace(/<\/?script>/g, ""), context);
    assert.equal(context.__bhViewer, parent);
    for (const receive of listeners) receive({ source: parent, data: { type: CAPTURE_REQUEST, source: "" } });
  });
}
import { STORAGE_CHANGED, STORAGE_READY, STORAGE_SAVE, withFrameStorage } from "./api";
import type { SavedChange } from "./frameStorage";

type Said = { type: string; key?: string; value?: string | null; count?: number };

/** Runs what the viewer adds to a page, and gives the page's side of it. */
function frame(saved: [string, string][] = [], limit = 1000) {
  const window = new Window();
  const said: Said[] = [];
  const parent = { postMessage: (message: Said) => { said.push(message); } };
  const script = withFrameStorage("<!doctype html><p>x", saved, limit).match(/<script>([\s\S]*?)<\/script>/)![1];
  Object.defineProperty(window, "parent", { value: parent });
  new Function("window", "StorageEvent", "DOMException", "location", "__name", `const addEventListener = null, parent = p => p;\n${script}`)(
    window, window.StorageEvent, DOMException, window.location, (fn: unknown) => fn);
  const heard: [string | null, string | null, string | null][] = [];
  window.addEventListener("storage", (event) => { const e = event as unknown as StorageEvent; heard.push([e.key, e.oldValue, e.newValue]); });
  return {
    store: window.localStorage as unknown as Storage & Record<string, string>, session: window.sessionStorage as unknown as Storage, heard,
    saves: () => said.filter((m) => m.type === STORAGE_SAVE).map((m) => [m.key, m.value]),
    ready: () => said.some((m) => m.type === STORAGE_READY),
    change: (changes: SavedChange[], heardCount: number, whole = false, source: unknown = parent) => {
      window.dispatchEvent(Object.assign(new window.Event("message"), { source, data: { type: STORAGE_CHANGED, changes, whole, heard: heardCount } }));
    },
  };
}

test("a page's own localStorage starts with what it saved and works like a browser's", () => {
  const page = frame([["ella", "</script><b>"], ["__proto__", "p"]]);
  assert.ok(page.ready());
  assert.equal(page.store.getItem("ella"), "</script><b>");
  assert.equal(page.store.getItem("__proto__"), "p");
  assert.equal(page.store.getItem("nothing"), null);
  page.store.setItem("sam", 3 as never);
  page.store.sam = "3"; // the same again is no change
  page.store.zoe = "1";
  delete page.store.ella;
  assert.deepEqual(Object.keys(page.store), ["__proto__", "sam", "zoe"]);
  assert.equal(page.store.length, 3);
  assert.equal(page.store.key(1), "sam");
  assert.ok("zoe" in page.store && !("ella" in page.store));
  page.store.clear();
  assert.deepEqual(page.saves(), [["sam", "3"], ["zoe", "1"], ["ella", null], ["__proto__", null], ["sam", null], ["zoe", null]]);
  page.session.setItem("tab", "1");
  assert.equal(page.session.getItem("tab"), "1");
  assert.equal(page.saves().length, 6); // the session's stays here
});

test("a page that saves too much is told so, and keeps what it had", () => {
  const page = frame([["a", "1234"]], 10);
  assert.throws(() => page.store.setItem("b", "123456"), { name: "QuotaExceededError" });
  page.store.setItem("b", "1234");
  assert.throws(() => page.store.setItem("a", "12345"), { name: "QuotaExceededError" });
  page.store.setItem("a", "1");
  assert.deepEqual({ ...page.store }, { a: "1", b: "1234" });
});

test("a change from elsewhere reaches the page as a storage event, but never undoes its newer one", () => {
  const page = frame([["ella", "0"], ["sam", "0"]]);
  page.store.setItem("ella", "1");
  page.change([["ella", "0"], ["sam", "1"]], 0); // sent before the viewer heard of ella's
  assert.deepEqual({ ...page.store }, { ella: "1", sam: "1" });
  assert.deepEqual(page.heard, [["sam", "0", "1"]]);
  page.change([["ella", "2"]], 1, true);
  assert.deepEqual({ ...page.store }, { ella: "2" });
  page.change([["ella", "9"]], 1, false, {}); // not from the viewer
  assert.equal(page.store.ella, "2");
  assert.equal(page.saves().length, 1);
});

// -- The viewer's side ---------------------------------------------------------

type Post = { client: string; batches: { seq: number; changes: Record<string, string | null> }[] };
const globals = globalThis as unknown as { window?: unknown };
let server: { version: number; data: Record<string, string> };
let posts: Post[];
let status: number;
let reads: number;
const landed = new Map<string, number>();
/** The next save lands, but its answer never arrives. */
let lose = false;
/** Holds the answer to a save, which has landed, until it is let go. */
let answer: Promise<void> | null;

beforeEach(() => {
  globals.window = new EventTarget();
  server = { version: 0, data: {} };
  posts = [];
  status = 200;
  reads = 0;
  answer = null;
  mock.timers.enable({ apis: ["setTimeout"] });
  mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") { reads += 1; return Response.json(server); }
    if (status !== 200) return Response.json({}, { status });
    const post = JSON.parse(String(init.body)) as Post;
    posts.push(post);
    // The server's rule: a window's batch lands once.
    const fresh = post.batches.filter((batch) => batch.seq > (landed.get(post.client) ?? 0));
    if (fresh.length) {
      save(Object.assign({}, ...fresh.map((batch) => batch.changes)));
      landed.set(post.client, fresh[fresh.length - 1].seq);
    }
    const { version } = server;
    if (lose) { lose = false; throw new Error("the connection dropped"); }
    await answer;
    return Response.json({ version });
  });
});
afterEach(() => { mock.timers.reset(); mock.restoreAll(); delete globals.window; });

function save(changes: Record<string, string | null>) {
  const data: Record<string, string | null> = { ...server.data, ...changes };
  server = { version: server.version + 1, data: Object.fromEntries(Object.entries(data).filter((entry): entry is [string, string] => entry[1] !== null)) };
}
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); await new Promise((done) => setImmediate(done)); };

async function viewer(id: string) {
  const { savedPage } = await import("./savedPage");
  const { emitAppEvent } = await import("@/lib/appEvents");
  const page = savedPage(id);
  const release = page.hold();
  await page.ready();
  const told: SavedChange[][] = [];
  const own = (changes: SavedChange[]) => { told.push(changes); };
  page.listen(own);
  return { page, told, own, release, savedPage,
    heard: async (version: number, client: string, changes: Record<string, string | null> | null) => {
      emitAppEvent("app:playground-saved", { _type: "playground_saved", id, version, client, changes });
      await settle();
    } };
}

test("changes are saved at once, then together, and other windows' arrive in order", async () => {
  server = { version: 4, data: { ella: "0" } };
  const { page, told, own, heard, release } = await viewer("pg_order");
  page.change("ella", "1", own);
  page.change("sam", "1", own);
  page.change("sam", "2", own);
  await settle();
  assert.deepEqual(posts.flatMap((p) => p.batches.map((batch) => batch.changes)), [{ ella: "1" }]);
  mock.timers.tick(500);
  await settle();
  assert.deepEqual(posts.flatMap((p) => p.batches.map((batch) => batch.changes)), [{ ella: "1" }, { sam: "2" }]);
  assert.deepEqual(told, []);

  await heard(5, posts[0].client, { ella: "1" });
  await heard(6, posts[0].client, { sam: "2" });
  save({ ella: null, zoe: "1" });
  await heard(7, "phone", { ella: null, zoe: "1" });
  assert.deepEqual(told, [[["ella", null], ["zoe", "1"]]]);
  assert.equal(reads, 1);
  // One was missed: read it all again.
  save({ sam: "8" });
  save({ zoe: "9" });
  await heard(9, "phone", { zoe: "9" });
  assert.equal(reads, 2);
  assert.deepEqual(Object.fromEntries(page.values), { sam: "8", zoe: "9" });
  release();
});

test("a save that landed after another window's wins, whichever is heard of first", async () => {
  const { page, told, own, heard, release } = await viewer("pg_race");
  save({ ella: "theirs" }); // 1
  page.change("ella", "mine", own); // 2
  await settle();
  await heard(1, "phone", { ella: "theirs" });
  assert.equal(page.values.get("ella"), "mine");
  assert.deepEqual(told, []);
  release();
});

test("another window's later save to the same key counts, even heard of before this one's answer", async () => {
  const { page, told, own, heard, release } = await viewer("pg_late");
  let letGo = () => {};
  answer = new Promise((done) => { letGo = done; });
  page.change("ella", "mine", own); // 1
  page.change("sam", "mine", own); // waits
  await settle();
  save({ ella: "theirs", sam: "theirs" }); // 2
  await heard(1, posts[0].client, { ella: "mine" });
  await heard(2, "phone", { ella: "theirs", sam: "theirs" });
  assert.equal(page.values.get("ella"), "mine");
  letGo();
  await settle();
  assert.deepEqual(told, [[["ella", "theirs"]]]);
  mock.timers.tick(500);
  await settle(); // 3: sam's own lands last
  assert.deepEqual(Object.fromEntries(page.values), server.data);
  assert.deepEqual(server.data, { ella: "theirs", sam: "mine" });
  release();
});

test("a closing window's last request brings the save on its way along, under its own number", async () => {
  const { page, own, release } = await viewer("pg_leave");
  let letGo = () => {};
  answer = new Promise((done) => { letGo = done; });
  page.change("ella", "1", own);
  await settle();
  page.change("sam", "1", own);
  save({ ella: "theirs" }); // the first had landed, and another window changed it since
  (globals.window as EventTarget).dispatchEvent(new Event("pagehide"));
  await settle();
  assert.deepEqual(posts[1].batches.map((batch) => batch.changes), [{ ella: "1" }, { sam: "1" }]);
  assert.equal(posts[1].batches[0].seq, posts[0].batches[0].seq);
  assert.deepEqual(server.data, { ella: "theirs", sam: "1" });
  // The window stayed after all: it asks about the second, then shows what the server has.
  letGo();
  await settle();
  mock.timers.tick(500);
  await settle();
  assert.deepEqual(Object.fromEntries(page.values), server.data);
  assert.equal(server.version, 3);
  release();
});

test("a save whose answer was lost never undoes another window's later change", async () => {
  const { page, told, own, heard, release } = await viewer("pg_lost");
  lose = true;
  page.change("ella", "mine", own); // 1
  await settle();
  save({ ella: "theirs" }); // 2
  await heard(1, posts[0].client, { ella: "mine" });
  await heard(2, "phone", { ella: "theirs" });
  mock.timers.tick(2_000);
  await settle();
  assert.deepEqual(server, { version: 2, data: { ella: "theirs" } });
  assert.deepEqual(told, [[["ella", "theirs"]]]);
  release();
});

for (const closing of [false, true]) test(`however many saves go unanswered, none is renumbered${closing ? ", and a closing window sends what waits" : ""}`, async () => {
  const { page, own, release } = await viewer(`pg_many_${closing}`);
  lose = true;
  page.change("ella", "mine", own); // lands, unheard
  await settle();
  save({ ella: "theirs" });
  status = 503;
  for (let i = 1; i <= 15; i += 1) {
    page.change("sam", String(i), own);
    mock.timers.tick(30_000);
    await settle();
  }
  status = 200;
  if (closing) (globals.window as EventTarget).dispatchEvent(new Event("pagehide"));
  else mock.timers.tick(30_000);
  await settle();
  assert.equal(posts[1].batches[0].seq, posts[0].batches[0].seq);
  assert.equal(posts[1].batches.length, closing ? 11 : 10);
  if (!closing) { mock.timers.tick(500); await settle(); }
  assert.deepEqual(server.data, { ella: "theirs", sam: "15" });
  assert.deepEqual(Object.fromEntries(page.values), server.data);
  release();
});

test("a save the server couldn't take is kept and tried again, even once the page is closed", async () => {
  const { page, own, release, savedPage } = await viewer("pg_retry");
  status = 503;
  page.change("ella", "1", own);
  await settle();
  release();
  assert.equal(savedPage("pg_retry"), page); // reopening sees what still waits
  status = 200;
  mock.timers.tick(2_000);
  await settle();
  assert.deepEqual(server.data, { ella: "1" });
  mock.timers.tick(500);
  assert.notEqual(savedPage("pg_retry"), page);
});
