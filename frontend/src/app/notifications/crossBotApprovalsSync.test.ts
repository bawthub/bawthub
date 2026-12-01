import { strict as assert } from "node:assert";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { ApprovalApiRow } from "../chat/approvalHost";
import { markApprovalEvent } from "../chat/approvalHydrationGuard";
import { APPROVAL_SNAPSHOT_GRACE_MS, useChatStore, type PendingApproval } from "../chat/useChatStore";
import {
  ERROR_BACKOFF_INITIAL_MS, ERROR_BACKOFF_MAX_MS, GRACE_RECHECK_MARGIN_MS, STALE_RECHECK_MS, convergenceDelay,
  createCrossBotApprovalsSync,
} from "./crossBotApprovalsSync";
import { countPendingApprovals } from "./pendingApprovals";

const T0 = 1_800_000_000_000;
const GRACE = APPROVAL_SNAPSHOT_GRACE_MS;
/** Invariant bound: a non-rejected omitted ID is gone by receivedAt + grace + margin + one stale cadence. */
const clearBy = (receivedAt: number) => receivedAt + GRACE + GRACE_RECHECK_MARGIN_MS + STALE_RECHECK_MS;

function approval(requestId: string, receivedAt: number): PendingApproval {
  return {
    requestId, toolName: "Bash", arguments: {}, subject: "", label: "", prompt: "",
    severity: "high", policyId: null, turnId: null, receivedAt,
  };
}
const row = (id: string, bot = "snark"): ApprovalApiRow =>
  ({ id, bot_id: bot, status: "pending", tool_name: "Bash", created_at: new Date(T0).toISOString() }) as ApprovalApiRow;

const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
const count = () => countPendingApprovals(useChatStore.getState().pendingApprovalsByBot);
const ids = (bot: string) => Object.keys(useChatStore.getState().pendingApprovalsByBot[bot] ?? {}).sort();
const hold = (bot: string, id: string, receivedAt: number) =>
  useChatStore.getState().setPendingApproval(bot, approval(id, receivedAt));
/** Advance fake time to an absolute instant in small steps so every due timer fires in order. */
async function advanceTo(at: number, step = 250) {
  while (Date.now() < at) {
    mock.timers.tick(Math.min(step, at - Date.now()));
    await flush();
  }
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });
  useChatStore.setState({ pendingApprovalsByBot: {} });
});
afterEach(() => { mock.timers.reset(); });

test("r1 single-bot: missed approval_resolved + empty snapshot inside grace converges after grace without another signal", async () => {
  hold("snark", "req-1", T0); // live tool_approval_required; its approval_resolved is then missed
  const fetchRows = mock.fn(async () => [] as ApprovalApiRow[]);
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => false });

  mock.timers.tick(5_000);
  await sync.load(); // focus/bell hydration 5s later: server says nothing pending
  assert.equal(count(), 1, "grace window still retains the live row");

  await advanceTo(T0 + GRACE + GRACE_RECHECK_MARGIN_MS);
  assert.equal(fetchRows.mock.callCount(), 2, "exactly one automatic recheck");
  assert.equal(count(), 0, "bell/title converge to the authoritative empty snapshot");

  await advanceTo(Date.now() + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), 2, "converged: nothing self-scheduled");
  sync.dispose();
});

test("a converged snapshot schedules nothing", async () => {
  hold("snark", "req-1", T0);
  const fetchRows = mock.fn(async () => [row("req-1")]);
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => false });
  await sync.load();
  await advanceTo(T0 + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), 1);
  assert.equal(count(), 1);
  sync.dispose();
});

test("r2 two-bot: a forever guard-rejected bot never delays another bot's grace convergence", async () => {
  hold("botA", "stale-a", T0 - 2 * GRACE);
  hold("botB", "req-b", T0);
  const fetchRows = mock.fn(async () => { markApprovalEvent("botA"); return [] as ApprovalApiRow[]; });
  const sync = createCrossBotApprovalsSync(["botA", "botB"], { fetchRows, isHidden: () => false });

  mock.timers.tick(5_000);
  await sync.load();
  await advanceTo(clearBy(T0));
  assert.deepEqual(ids("botB"), [], "B converged by its own bound");
  assert.deepEqual(ids("botA"), ["stale-a"], "A's guard preserved: discarded snapshots never overwrite");
  sync.dispose();
});

test("r3 one-bot/two-ID: an old guard-rejected ID cannot starve a younger omitted ID in the same bucket", async () => {
  hold("snark", "old", T0 - 2 * GRACE);
  hold("snark", "young", T0);
  let rejections = 4; // the guard discards the first four snapshots, then events stop
  const fetchRows = mock.fn(async () => {
    if (rejections > 0) { rejections -= 1; markApprovalEvent("snark"); }
    return [] as ApprovalApiRow[];
  });
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => false });

  await sync.load();
  await advanceTo(clearBy(T0));
  assert.deepEqual(ids("snark"), [], "both IDs clear; young no later than its own bound");
  const fetched = fetchRows.mock.callCount();
  await advanceTo(Date.now() + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), fetched, "converged: nothing self-scheduled");
  sync.dispose();
});

test("invariant: multi-bot multi-ID with a forever guard-rejected ID; others clear by bound, timer stops at convergence", async () => {
  // A: forever rejected. B: mixed ages, transiently rejected. C: two in-grace IDs of different ages.
  hold("botA", "a-old", T0 - 2 * GRACE);
  hold("botB", "b-old", T0 - 2 * GRACE);
  hold("botB", "b-young", T0 - 3_000);
  hold("botC", "c-1", T0 - 12_000);
  hold("botC", "c-2", T0);
  let rejectA = true;
  let rejectB = 4;
  const fetchRows = mock.fn(async () => {
    if (rejectA) markApprovalEvent("botA");
    if (rejectB > 0) { rejectB -= 1; markApprovalEvent("botB"); }
    return [] as ApprovalApiRow[];
  });
  const sync = createCrossBotApprovalsSync(["botA", "botB", "botC"], { fetchRows, isHidden: () => false });
  await sync.load();

  const bounds: Array<[string, string, number]> = [
    ["botB", "b-old", clearBy(T0) /* past grace: first applied snapshot after transient rejections */],
    ["botC", "c-1", clearBy(T0 - 12_000)],
    ["botB", "b-young", clearBy(T0 - 3_000)],
    ["botC", "c-2", clearBy(T0)],
  ];
  for (const [bot, id, at] of [...bounds].sort((x, y) => x[2] - y[2])) {
    await advanceTo(at);
    assert.ok(!ids(bot).includes(id), `${bot}/${id} still held at its bound`);
  }
  assert.deepEqual(ids("botA"), ["a-old"], "forever-rejected ID is never force-dropped");

  // Still stale (A): rechecks continue at the stale cadence, uncapped.
  let before = fetchRows.mock.callCount();
  await advanceTo(Date.now() + 6 * STALE_RECHECK_MS);
  assert.equal(fetchRows.mock.callCount() - before, 6, "one small fetch per 5s while stale");

  // Events for A stop: next recheck applies, state converges, timer stops.
  rejectA = false;
  await advanceTo(Date.now() + STALE_RECHECK_MS);
  assert.equal(count(), 0);
  before = fetchRows.mock.callCount();
  await advanceTo(Date.now() + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), before, "no timer after convergence");
  sync.dispose();
});

test("never schedules or fires while hidden; a visibility load resumes recovery", async () => {
  hold("snark", "stale", T0 - 2 * GRACE);
  let hidden = true;
  const fetchRows = mock.fn(async () => { markApprovalEvent("snark"); return [] as ApprovalApiRow[]; });
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => hidden });

  await sync.load(); // e.g. initial load in a background tab
  await advanceTo(T0 + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), 1, "hidden: nothing armed");

  hidden = false;
  await sync.load(); // visibilitychange → visible
  await advanceTo(Date.now() + STALE_RECHECK_MS);
  assert.equal(fetchRows.mock.callCount(), 3, "visible: recovery resumes");

  hidden = true; // hidden after a timer was armed
  await advanceTo(Date.now() + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), 3, "an armed timer firing while hidden does not fetch");
  sync.dispose();
});

test("overlapping loads coalesce into one rerun from a fresh snapshot; a stale in-flight snapshot is not applied", async () => {
  hold("snark", "old", T0 - 2 * GRACE);
  const pending: Array<(rows: ApprovalApiRow[]) => void> = [];
  const fetchRows = mock.fn(() => new Promise<ApprovalApiRow[]>((resolve) => { pending.push(resolve); }));
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => false });

  const first = sync.load();
  void sync.load();
  void sync.load(); // both coalesce into a single rerun
  markApprovalEvent("snark"); // live event lands while the first fetch is in flight
  pending.shift()!([]);
  await first;
  await flush();
  assert.deepEqual(ids("snark"), ["old"], "first snapshot discarded by the generation guard");
  assert.equal(fetchRows.mock.callCount(), 2, "exactly one rerun");

  pending.shift()!([]);
  await flush();
  assert.deepEqual(ids("snark"), [], "rerun's fresh snapshot applies");
  await advanceTo(T0 + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), 2, "converged: no timer");
  sync.dispose();
});

test("grace-expiry recheck fails N times then recovers: ID clears within one backoff step, no timer after", async () => {
  hold("snark", "req-1", T0); // its approval_resolved was missed
  const N = 4;
  let failures = 0;
  const attempts: number[] = [];
  let lastFailureAt = 0;
  const fetchRows = mock.fn(async () => {
    attempts.push(Date.now());
    if (attempts.length > 1 && failures < N) { failures += 1; lastFailureAt = Date.now(); throw new Error("503"); }
    return [] as ApprovalApiRow[];
  });
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => false });

  mock.timers.tick(5_000);
  await sync.load(); // succeeds: mismatch known (req-1 omitted, inside grace)
  const graceDue = T0 + GRACE + GRACE_RECHECK_MARGIN_MS;
  const stepAfterLastFailure = Math.min(ERROR_BACKOFF_INITIAL_MS * 2 ** (N - 1), ERROR_BACKOFF_MAX_MS);
  await advanceTo(graceDue + 5_000 + 10_000 + 20_000 + stepAfterLastFailure);
  assert.deepEqual(attempts.slice(1).map((t) => t - graceDue), [0, 5_000, 15_000, 35_000, 75_000],
    "grace recheck, then 5s/10s/20s/40s exponential backoff");
  assert.equal(count(), 0, "converged on the first successful fetch");
  assert.ok(attempts.at(-1)! - lastFailureAt <= stepAfterLastFailure, "within one backoff step of recovery");

  const fetched = fetchRows.mock.callCount();
  await advanceTo(Date.now() + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), fetched, "zero timers after convergence");
  sync.dispose();
});

test("fetch-failure backoff caps at 60s with no count cap, resets on success, stops on dispose", async () => {
  hold("snark", "stale", T0 - 2 * GRACE);
  let down = false;
  const attempts: number[] = [];
  const fetchRows = mock.fn(async () => {
    attempts.push(Date.now());
    if (down) throw new Error("offline");
    markApprovalEvent("snark"); // guard keeps the stale ID held: known mismatch persists
    return [] as ApprovalApiRow[];
  });
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => false });
  await sync.load();
  down = true;
  await advanceTo(T0 + 20 * 60_000, 1_000);
  const gaps = attempts.slice(1).map((t, i) => t - attempts[i]);
  assert.deepEqual(gaps.slice(0, 6), [5_000, 5_000, 10_000, 20_000, 40_000, 60_000]);
  assert.ok(gaps.length > 20 && gaps.slice(6).every((g) => g === ERROR_BACKOFF_MAX_MS), "uncapped count at 60s");

  down = false; // recover: back to the 5s stale cadence (backoff reset)
  await advanceTo(Date.now() + ERROR_BACKOFF_MAX_MS + 2 * STALE_RECHECK_MS, 1_000);
  const tail = attempts.slice(-3);
  assert.deepEqual([tail[1] - tail[0], tail[2] - tail[1]], [STALE_RECHECK_MS, STALE_RECHECK_MS]);
  down = true;
  await advanceTo(Date.now() + STALE_RECHECK_MS, 1_000);
  const afterReset = attempts.length;
  await advanceTo(Date.now() + ERROR_BACKOFF_INITIAL_MS, 1_000);
  assert.equal(attempts.length, afterReset + 1, "first post-success failure retries after 5s again");

  sync.dispose();
  const disposedAt = attempts.length;
  await advanceTo(Date.now() + 10 * 60_000, 5_000);
  assert.equal(attempts.length, disposedAt, "dispose stops the backoff");
});

test("no retry after a fetch failure without a known mismatch, or once the mismatch resolves live", async () => {
  hold("snark", "req-1", T0);
  let down = true;
  const fetchRows = mock.fn(async () => {
    if (down) throw new Error("offline");
    return [] as ApprovalApiRow[];
  });
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => false });
  await sync.load(); // first-ever fetch fails: nothing known, nothing armed
  await advanceTo(T0 + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), 1);

  hold("snark", "req-2", Date.now());
  down = false;
  await sync.load(); // success: req-1 and req-2 known omitted (req-2 inside grace)
  down = true;
  useChatStore.getState().clearPendingApproval("snark", { requestId: "req-2" }); // live approval_resolved
  await advanceTo(Date.now() + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), 2, "known mismatch resolved live: nothing to recover");
  sync.dispose();
});

test("a failure while hidden arms no backoff", async () => {
  hold("snark", "req-1", T0);
  let hidden = false;
  let down = false;
  const fetchRows = mock.fn(async () => {
    if (down) throw new Error("offline");
    return [] as ApprovalApiRow[];
  });
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => hidden });
  await sync.load();
  down = true;
  hidden = true;
  await sync.load(); // e.g. a signal racing the tab being hidden
  await advanceTo(T0 + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), 2);
  sync.dispose();
});

test("dispose cancels a pending recheck", async () => {
  hold("snark", "req-1", T0);
  const fetchRows = mock.fn(async () => [] as ApprovalApiRow[]);
  const sync = createCrossBotApprovalsSync(["snark"], { fetchRows, isHidden: () => false });
  await sync.load();
  sync.dispose();
  await advanceTo(T0 + 10 * 60_000, 5_000);
  assert.equal(fetchRows.mock.callCount(), 1);
});

test("convergenceDelay is the minimum per-ID due over IDs the server omits", () => {
  const bucket = { a: approval("a", T0 - 10_000), b: approval("b", T0 - 20_000), c: approval("c", T0) };
  assert.equal(convergenceDelay(bucket, new Set(["c"]), T0), GRACE - 20_000 + GRACE_RECHECK_MARGIN_MS);
  assert.equal(convergenceDelay(bucket, new Set(["a", "b", "c"]), T0), null);
  assert.equal(convergenceDelay(undefined, new Set(), T0), null);
  // Past-grace and in-grace IDs in one bucket: each keeps its own due; the earliest wins.
  const mixed = { old: approval("old", T0 - 60_000), young: approval("young", T0 - 29_000) };
  assert.equal(convergenceDelay(mixed, new Set(), T0), GRACE - 29_000 + GRACE_RECHECK_MARGIN_MS);
  assert.equal(convergenceDelay({ old: mixed.old, young: approval("young", T0) }, new Set(), T0), STALE_RECHECK_MS);
});

test("TASK-1672: resolve missed while SSE was down → connect hydration clears the bell and reports the stale ID", async () => {
  hold("snark", "req-missed", T0); // live tool_approval_required; approval_resolved lands while the stream is down
  const reports: unknown[] = [];
  const fetchRows = mock.fn(async () => [] as ApprovalApiRow[]);
  const sync = createCrossBotApprovalsSync(["snark"], {
    fetchRows, isHidden: () => false, onStaleCleared: (c) => reports.push(...c),
  });
  await advanceTo(T0 + GRACE + 60_000, 5_000);
  assert.equal(count(), 1, "no focus or bell open: still stale");

  await sync.load("connect"); // app:sse-connected after the reconnect
  assert.equal(count(), 0, "bell clears on reconnect alone");
  assert.deepEqual(reports, [{ botId: "snark", requestId: "req-missed", heldMs: GRACE + 60_000, trigger: "connect" }]);
  sync.dispose();
});

test("TASK-1672: a snapshot that confirms the held ID reports nothing", async () => {
  hold("snark", "req-live", T0);
  const reports: unknown[] = [];
  const sync = createCrossBotApprovalsSync(["snark"], {
    fetchRows: async () => [row("req-live")], isHidden: () => false, onStaleCleared: (c) => reports.push(...c),
  });
  await sync.load("connect");
  assert.equal(count(), 1);
  assert.deepEqual(reports, []);
  sync.dispose();
});

test("TASK-1672: overlapping signals during an in-flight load coalesce to one rerun carrying the latest trigger", async () => {
  hold("snark", "req-ovl", T0);
  mock.timers.tick(GRACE + 60_000);
  const reports: { trigger: string }[] = [];
  let release: (rows: ApprovalApiRow[]) => void = () => {};
  const fetchRows = mock.fn(() => new Promise<ApprovalApiRow[]>((r) => { release = r; }));
  const sync = createCrossBotApprovalsSync(["snark"], {
    fetchRows, isHidden: () => false, onStaleCleared: (c) => reports.push(...c),
  });
  void sync.load("connect");
  void sync.load("online");
  void sync.load("pageshow");
  release([row("req-ovl")]); // first snapshot still lists it
  await flush();
  assert.equal(fetchRows.mock.callCount(), 2, "one coalesced rerun");
  release([]);
  await flush();
  assert.equal(count(), 0);
  assert.deepEqual(reports.map((r) => r.trigger), ["pageshow"]);
  sync.dispose();
});
