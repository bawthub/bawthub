import assert from "node:assert/strict";
import test from "node:test";
import { addressPanel, liveCallWarning, labelProblem, phoneAddress, updateCommands, updateHeadline, upgradePanel } from "./updatesView";

const base = { installed: "0.1.156", channel: "stable" as const, feedError: null, latest: null };

test("an unknown installed version never reads as up to date", () => {
  const h = updateHeadline({ ...base, installed: null, status: "installed_unknown" });
  assert.equal(h.tone, "warn");
  assert.doesNotMatch(h.text, /newest|up to date/i);
});

test("headline names the available version and explains a failed check", () => {
  const latest = { version: "0.1.157", channel: "stable" as const, name: "", notes: "", url: "", publishedAt: null };
  assert.equal(updateHeadline({ ...base, latest, status: "update_available" }).text, "BawtHub 0.1.157 is available.");
  assert.match(updateHeadline({ ...base, status: "unavailable", feedError: "GitHub didn't answer in time." }).text, /didn't answer/);
});

const rel = (version: string) => ({ version, channel: "stable" as const, name: "", notes: "", url: "", publishedAt: null });

test("the update commands use the installer's update mode", () => {
  const commands = updateCommands({ status: "update_available", latest: rel("0.1.157") });
  assert.equal(commands.length, 2);
  for (const c of commands) assert.match(c.command, /install\.sh.* update$/);
});

test("the install-line command targets the newer release, previews included", () => {
  assert.match(updateCommands({ status: "update_available", latest: rel("0.1.158-rc.1") })[0]!.command,
    /releases\/download\/v0\.1\.158-rc\.1\/install\.sh \| bash -s -- update$/);
});

test("no command unless a newer release is confirmed; never a latest fallback", () => {
  // A preview install on Stable: the older stable candidate must not be offered.
  assert.deepEqual(updateCommands({ status: "up_to_date", latest: rel("0.1.155") }), []);
  for (const status of ["installed_unknown", "no_eligible_release", "unavailable"] as const) {
    assert.deepEqual(updateCommands({ status, latest: status === "installed_unknown" ? rel("0.1.157") : null }), [], status);
  }
  assert.deepEqual(updateCommands({ status: "update_available", latest: null }), []);
  assert.deepEqual(updateCommands({ status: "update_available", latest: rel("0.1.157; rm -rf /") }), []);
});

// TASK-2924: the Update card driven by the host update runner.
const runner = (over: Partial<NonNullable<Parameters<typeof upgradePanel>[0]["upgrade"]>> = {}) =>
  ({ available: true, pending: false, last: null, ...over });
const finished = (state: "updated" | "rolled_back" | "failed", message: string | null = null) => ({
  state, version: "0.1.157", startedAt: "2026-12-09T06:00:00Z", finishedAt: "2026-12-09T06:05:00Z", message, log: "/home/u/bawthub/deploy/.update-runner/update.log",
});

test("no runner means no Update card", () => {
  assert.equal(upgradePanel({ status: "update_available", latest: rel("0.1.157") }).kind, "unavailable");
  assert.equal(upgradePanel({ status: "update_available", latest: rel("0.1.157"), upgrade: runner({ available: false }) }).kind, "unavailable");
});

test("a confirmed newer release is offered; nothing is offered when up to date", () => {
  const p = upgradePanel({ status: "update_available", latest: rel("0.1.157"), upgrade: runner() });
  assert.deepEqual(p, { kind: "idle", offer: "0.1.157", result: null });
  const q = upgradePanel({ status: "up_to_date", latest: rel("0.1.157"), upgrade: runner() });
  assert.equal(q.kind === "idle" && q.offer, null);
});

test("a pending or running update shows progress, not the offer", () => {
  const pending = upgradePanel({ status: "update_available", latest: rel("0.1.157"), upgrade: runner({ pending: true }) });
  assert.equal(pending.kind, "in_progress");
  const running = upgradePanel({ status: "update_available", latest: rel("0.1.158"), upgrade: runner({ last: { ...finished("updated"), state: "running", finishedAt: null } }) });
  assert.ok(running.kind === "in_progress" && running.version === "0.1.157" && /reconnects/.test(running.text));
});

test("the last result survives the restart: success, rollback with the log path", () => {
  const ok = upgradePanel({ status: "up_to_date", latest: rel("0.1.157"), upgrade: runner({ last: finished("updated") }) });
  assert.ok(ok.kind === "idle" && ok.result?.tone === "ok" && ok.result.log === null && /0\.1\.157/.test(ok.result.text));
  const back = upgradePanel({ status: "update_available", latest: rel("0.1.157"), upgrade: runner({ last: finished("rolled_back", "went back") }) });
  assert.ok(back.kind === "idle" && back.result?.tone === "warn" && back.result.text === "went back" && back.result.log && back.offer === "0.1.157");
});

// TASK-3040: a rename runs through the same host runner but shows in the Address card.
const addr = { origin: "https://hub.names.example.test:8443", managed: true, suffix: ".names.example.test:8443", label: "hub", canRename: true };
const run = (last: object | null, extra: object = {}) => ({ available: true, pending: false, last: last as never, ...extra });

test("a rename never shows as an update", () => {
  const renaming = { state: "running", action: "rename", version: null, startedAt: null, finishedAt: null, message: null, log: null };
  assert.equal(upgradePanel({ status: "up_to_date", latest: null, upgrade: run(renaming) }).kind, "idle");
  assert.deepEqual(upgradePanel({ status: "up_to_date", latest: null, upgrade: run(null, { pending: true, pendingAction: "rename" }) }),
    { kind: "idle", offer: null, result: null });
  const done = { ...renaming, state: "renamed", name: "https://hub.names.example.test:8443" };
  assert.equal((upgradePanel({ status: "up_to_date", latest: null, upgrade: run(done) }) as { result: unknown }).result, null);
});

test("the address card follows the rename and links the new address until you're on it", () => {
  assert.equal(addressPanel({ address: addr, upgrade: run(null) }).canRename, true);
  const pending = addressPanel({ address: addr, upgrade: run(null, { pending: true, pendingAction: "rename" }) });
  assert.equal(pending.renaming, true);
  assert.equal(pending.canRename, false);
  const renamed = { state: "renamed", action: "rename", name: "https://den.names.example.test:8443", message: "This computer's address is now https://den.names.example.test:8443.", version: null, startedAt: null, finishedAt: null, log: null };
  assert.equal(addressPanel({ address: addr, upgrade: run(renamed) }).result?.next, "https://den.names.example.test:8443");
  assert.equal(addressPanel({ address: { ...addr, origin: "https://den.names.example.test:8443" }, upgrade: run(renamed) }).result?.next, null);
  assert.equal(addressPanel({ address: addr, upgrade: run({ ...renamed, name: "javascript:alert(1)" }) }).result?.next, null);
  // A status naming a host outside this install's domain is never a link.
  assert.equal(addressPanel({ address: addr, upgrade: run({ ...renamed, name: "https://den.elsewhere.example:8443" }) }).result?.next, null);
  const failed = addressPanel({ address: addr, upgrade: run({ ...renamed, state: "failed", name: null, message: "den is already taken. Choose another name." }) });
  assert.equal(failed.result?.tone, "warn");
  assert.equal(addressPanel({ address: undefined, upgrade: undefined }).origin, null);
});

test("a localhost address is only for this computer, unless the page is open at a network address", () => {
  const at = (origin: string, page?: string) => {
    const { origin: shown, thisComputerOnly } = addressPanel({ address: { ...addr, origin, managed: false }, upgrade: undefined }, page);
    return [shown, thisComputerOnly];
  };
  for (const local of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"]) {
    assert.deepEqual(at(local, "http://localhost:3000"), [local, true]);
  }
  assert.deepEqual(at("http://localhost:3000", "http://192.0.2.10:3000"), ["http://192.0.2.10:3000", false]);
  assert.deepEqual(at("https://hub.names.example.test:8443", "http://localhost:3000"), ["https://hub.names.example.test:8443", false]);
});

test("a phone gets only an https address it can open", () => {
  const at = (origin: string | null, page: string) => phoneAddress({ address: { ...addr, origin } }, page);
  for (const none of ["http://localhost:3000", "https://localhost:3000", "https://127.0.0.1", "http://192.0.2.10:3000", null]) {
    assert.equal(at(none, "http://localhost:3000"), null, String(none));
  }
  assert.equal(at("https://hub.example.test:8443", "http://localhost:3000"), "https://hub.example.test:8443");
  assert.equal(at("http://localhost:3000", "https://hub.example.test"), "https://hub.example.test");
  assert.equal(phoneAddress(undefined, "http://localhost:3000"), undefined);
  assert.equal(phoneAddress(undefined, "https://hub.example.test"), "https://hub.example.test");
});

test("label problems match the name service's rule", () => {
  for (const ok of ["hub", "studio", "den-2", "a1b"]) assert.equal(labelProblem(ok), null, ok);
  for (const bad of ["Hub", "1hub", "ab", "hub-", "a--b", "i-hub", "xn-hub", "hub.x", "a".repeat(31)]) assert.notEqual(labelProblem(bad), null, bad);
});

test("an install that never checked doesn't read as a failure or as up to date", () => {
  const h = updateHeadline({ ...base, status: "not_checked" });
  assert.equal(h.text, "Not checked for updates yet.");
});

test("the update confirmation warns about calls it would end", () => {
  assert.equal(liveCallWarning(undefined), null);
  assert.equal(liveCallWarning(0), null);
  assert.match(liveCallWarning(1)!, /A voice call .* ends it/);
  assert.match(liveCallWarning(2)!, /2 voice calls .* end/);
});
