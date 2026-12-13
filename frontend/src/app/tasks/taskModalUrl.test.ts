import assert from "node:assert/strict";
import test from "node:test";
import {
  browserHistoryIndex,
  loadTaskModalOpening,
  observeHistoryWrites,
  pageRewriteOnClose,
  saveTaskModalOpening,
  readTaskModalParam,
  taskModalCloseSteps,
  taskModalDepth,
  taskModalRefMatches,
  withTaskModalDepth,
  withTaskModalParam,
} from "./taskModalUrl";

const CUID = "cmvri19iq00hf0mnz5ea57lgj";

test("reads a short id or cuid and ignores junk", () => {
  assert.equal(readTaskModalParam("?taskModal=task-1616"), "TASK-1616");
  assert.equal(readTaskModalParam(`?bot=al&taskModal=${CUID}`), CUID);
  assert.equal(readTaskModalParam("?taskModal=sample-task-13"), "sample-task-13", "seeded/imported ids");
  assert.equal(readTaskModalParam("?taskModal=../x"), null);
  assert.equal(readTaskModalParam("?taskModal=a%20b"), null);
  assert.equal(readTaskModalParam("?task=TASK-1616"), null, "?task= belongs to other surfaces");
  assert.equal(readTaskModalParam(""), null);
});

test("sets and clears the param without touching the page's own params", () => {
  assert.equal(withTaskModalParam("?bot=al", "TASK-7"), "?bot=al&taskModal=TASK-7");
  assert.equal(withTaskModalParam("?bot=al&taskModal=TASK-7", "TASK-8"), "?bot=al&taskModal=TASK-8");
  assert.equal(withTaskModalParam("?bot=al&taskModal=TASK-7", null), "?bot=al");
  assert.equal(withTaskModalParam("?taskModal=TASK-7", null), "");
});

test("depth survives the page's own history state and rejects junk", () => {
  const state = withTaskModalDepth({ from: "board" }, 2);
  assert.deepEqual(state, { from: "board", taskModalDepth: 2 });
  assert.equal(taskModalDepth(state), 2);
  assert.equal(taskModalDepth(null), 0);
  assert.equal(taskModalDepth({ taskModalDepth: "2" }), 0);
  assert.equal(taskModalDepth({ taskModalDepth: -1 }), 0);
  assert.equal(taskModalDepth({ taskModalDepth: 1.5 }), 0);
});

test("a URL showing TASK-N matches a popup opened by cuid once it has loaded", () => {
  const loaded = { id: CUID, shortId: "TASK-1616" };
  assert.equal(taskModalRefMatches("TASK-1616", "task-1616", null), true);
  assert.equal(taskModalRefMatches(CUID, CUID, null), true);
  assert.equal(taskModalRefMatches("TASK-1616", CUID, null), false);
  assert.equal(taskModalRefMatches("TASK-1616", CUID, loaded), true);
  assert.equal(taskModalRefMatches("TASK-1617", CUID, loaded), false);
  assert.equal(taskModalRefMatches("TASK-1616", "cother0000000000000000000", loaded), false, "a stale alias never matches");
  assert.equal(taskModalRefMatches(null, CUID, loaded), false);
  assert.equal(taskModalRefMatches("TASK-1616", null, loaded), false);
});

test("close steps back to the opening entry even after the page drops the depth state (F9 r1)", () => {
  // Popup pushed over index 0; the board then replaced its URL without
  // carrying state, so the entry's depth reads 0 but the index is still 1.
  assert.equal(taskModalCloseSteps(0, 1, 0), 1);
  // Stacked popups: two entries above the page.
  assert.equal(taskModalCloseSteps(3, 5, 0), 2);
  // Opened from a pasted link: nothing of ours to step back past.
  assert.equal(taskModalCloseSteps(4, 4, 0), 0);
  // No index known: the recorded depth is the fallback.
  assert.equal(taskModalCloseSteps(null, 2, 1), 1);
  assert.equal(taskModalCloseSteps(0, null, 2), 2);
  assert.equal(taskModalCloseSteps(5, 3, 0), 0, "never steps forward");
});

test("closing keeps a query the page wrote while the popup was open", () => {
  const opening = { pathname: "/tasks/board", search: "?updated=all" };
  assert.equal(pageRewriteOnClose(opening, { pathname: "/tasks/board", search: "?updated=all&view=status&taskModal=TASK-7" }), "?updated=all&view=status");
  assert.equal(pageRewriteOnClose(opening, { pathname: "/tasks/board", search: "?updated=all&taskModal=TASK-7" }), null);
  assert.equal(pageRewriteOnClose(opening, { pathname: "/tasks", search: "?taskModal=TASK-7" }), null, "another page is left alone");
});

test("the history index comes from the router's own history state", () => {
  const saved = (globalThis as { window?: unknown }).window;
  try {
    delete (globalThis as { window?: unknown }).window;
    assert.equal(browserHistoryIndex(), null);
    (globalThis as { window?: unknown }).window = { history: { state: { usr: null, key: "k", idx: 3 } } };
    assert.equal(browserHistoryIndex(), 3);
    (globalThis as { window?: unknown }).window = { history: { state: null } };
    assert.equal(browserHistoryIndex(), null);
    (globalThis as { window?: unknown }).window = { history: { state: { idx: "3" } } };
    assert.equal(browserHistoryIndex(), null);
  } finally {
    if (saved === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = saved;
  }
});

function memoryStore() {
  const items = new Map<string, string>();
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
}

test("a reload after the page dropped the depth still closes back to the page (F9 r2)", () => {
  const store = memoryStore();
  // Opened over the board at idx 0; the board then replaced its query (new key, depth lost).
  saveTaskModalOpening("key-after-replace", { index: 0, pathname: "/tasks/board", search: "" }, store);
  // Reload: refs are gone, the key and idx survive in history.state.
  const opening = loadTaskModalOpening("key-after-replace", 1, store);
  assert.deepEqual(opening, { index: 0, pathname: "/tasks/board", search: "" });
  assert.equal(taskModalCloseSteps(opening?.index ?? null, 1, 0), 1, "steps back to the page, no ghost entry");
});

test("a saved opening answers only for its own entry and never points forward", () => {
  const store = memoryStore();
  saveTaskModalOpening("a", { index: 2, pathname: "/tasks", search: "" }, store);
  assert.equal(loadTaskModalOpening("b", 3, store), null, "another entry's key, e.g. a link pushed later");
  assert.equal(loadTaskModalOpening("a", 1, store), null, "a base above the current entry is stale");
  assert.equal(loadTaskModalOpening("default", 3, store), null, "the router's placeholder key is never trusted");
  assert.equal(loadTaskModalOpening("a", 3, null), null, "no storage, no record");
  for (let i = 0; i < 25; i += 1) saveTaskModalOpening(`k${i}`, { index: 0, pathname: "/", search: "" }, store);
  assert.equal(loadTaskModalOpening("a", 3, store), null, "old records are pruned");
  assert.ok(loadTaskModalOpening("k24", 3, store));
  const broken = { getItem: () => "{not json", setItem: () => {} };
  assert.equal(loadTaskModalOpening("a", 3, broken), null);
});

function fakeHistory() {
  const log: string[] = [];
  const history = {
    url: "/",
    pushState(_data: unknown, _unused: string, url?: string | URL | null) {
      history.url = String(url);
      log.push(`push ${history.url}`);
    },
    replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
      history.url = String(url);
      log.push(`replace ${history.url}`);
    },
  };
  return { history, log };
}

test("observes each history write right after it lands, without a Navigation API (TASK-1616 F9 r2)", () => {
  const { history, log } = fakeHistory();
  const { pushState, replaceState } = history;
  const stop = observeHistoryWrites(history, () => log.push(`saw ${history.url}`));
  history.pushState(null, "", "/board?taskModal=TASK-1");
  history.replaceState(null, "", "/board?taskModal=TASK-1&q=x");
  assert.deepEqual(log, ["push /board?taskModal=TASK-1", "saw /board?taskModal=TASK-1", "replace /board?taskModal=TASK-1&q=x", "saw /board?taskModal=TASK-1&q=x"]);
  stop();
  assert.equal(history.pushState, pushState, "stopping restores the originals");
  assert.equal(history.replaceState, replaceState);
  history.replaceState(null, "", "/board");
  assert.equal(log.at(-1), "replace /board", "nothing observed after stop");
});

test("stopping never removes a history wrapper added later, and leaves its own inert", () => {
  const { history, log } = fakeHistory();
  const stop = observeHistoryWrites(history, () => log.push("ours"));
  const ours = history.replaceState;
  const later = function (this: unknown, ...args: Parameters<History["replaceState"]>) {
    log.push("later");
    ours.apply(this, args);
  };
  history.replaceState = later;
  stop();
  assert.equal(history.replaceState, later, "a later wrapper stays");
  history.replaceState(null, "", "/x");
  assert.deepEqual(log, ["later", "replace /x"], "ours no longer reports");
});
