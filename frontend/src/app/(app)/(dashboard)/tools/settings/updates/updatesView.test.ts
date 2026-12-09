import assert from "node:assert/strict";
import test from "node:test";
import { updateCommands, updateHeadline, upgradePanel } from "./updatesView";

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
