import assert from "node:assert/strict";
import { test } from "node:test";
import { markBox, type TauriInvoke } from "@/lib/desktopMode";
import { followOffer, noticeHere, openingNotice, updateActions, type DesktopUpdateNotice } from "./desktopUpdate";

const app = (answers: Record<string, unknown>): TauriInvoke => async (cmd) => {
  if (!(cmd in answers)) throw new Error(`Command ${cmd} not found`);
  const a = answers[cmd];
  if (a instanceof Error) throw a;
  return a;
};

test("an app from before the update check shows none of it", async () => {
  assert.equal(await openingNotice(app({})), null);
});

test("opening offers a newer version and stays quiet otherwise", async () => {
  const status = { version: "1.0.0", auto: true, failed: null };
  assert.deepEqual((await openingNotice(app({ update_status: status, check_update: "1.0.1" })))?.notice, { kind: "available", version: "1.0.1" });
  assert.equal((await openingNotice(app({ update_status: status, check_update: null })))?.notice, null);
  const offline = await openingNotice(app({ update_status: status, check_update: new Error("offline") }));
  assert.deepEqual(offline, { status: { version: "1.0.0", auto: true }, notice: null });
});

test("an install that didn't take is said first", async () => {
  const r = await openingNotice(app({ update_status: { version: "1.0.0", auto: false, failed: "1.0.1" }, check_update: "1.0.1" }));
  assert.deepEqual(r, { status: { version: "1.0.0", auto: false }, notice: { kind: "failed", version: "1.0.1" } });
});

test("a download in progress keeps its notice and can't be started twice; a failed one can be retried", async () => {
  const calls: string[] = [];
  const shown: DesktopUpdateNotice[] = [];
  let fail = () => {};
  const invoke: TauriInvoke = (cmd) => {
    calls.push(cmd);
    return cmd === "install_update" ? new Promise((_, no) => { fail = () => no(new Error("cut off")); }) : Promise.resolve("1.0.1");
  };
  const { checkNow, install } = updateActions(() => invoke, (n) => shown.push(n));
  const first = install("1.0.1");
  await checkNow();
  await install("1.0.1");
  assert.deepEqual(calls, ["install_update"]);
  assert.deepEqual(shown, [{ kind: "installing", version: "1.0.1" }]);
  fail();
  await first;
  assert.deepEqual(shown.at(-1), { kind: "failed", version: "1.0.1" });
  void install("1.0.1");
  assert.deepEqual(calls, ["install_update", "install_update"]);
});

test("Update names the version shown; one that replaced it is offered, not installed", async () => {
  const asked: unknown[] = [];
  const shown: DesktopUpdateNotice[] = [];
  const { install } = updateActions(() => async (_cmd, args) => { asked.push(args); return "1.0.2"; }, (n) => shown.push(n));
  await install("1.0.1");
  assert.deepEqual(asked, [{ version: "1.0.1" }]);
  assert.deepEqual(shown.at(-1), { kind: "available", version: "1.0.2" });
});

test("an offer follows what the other window found, and nothing else changes", () => {
  const old: DesktopUpdateNotice = { kind: "available", version: "1.0.1" };
  const failed: DesktopUpdateNotice = { kind: "failed", version: "1.0.1" };
  const newer = { version: "1.0.2", about: true };
  assert.deepEqual(followOffer(old, newer), { kind: "available", version: "1.0.2" });
  assert.deepEqual(followOffer(failed, newer), { kind: "available", version: "1.0.2" });
  assert.equal(followOffer(old, { version: "1.0.1", about: true }), old);
  assert.equal(followOffer(old, { version: null, about: true }), null);
  assert.equal(followOffer(failed, { version: null, about: true }), failed);
  // "Later" and a running download stay as they are.
  assert.equal(followOffer(null, newer), null);
  const installing: DesktopUpdateNotice = { kind: "installing", version: "1.0.1" };
  assert.equal(followOffer(installing, newer), installing);
});

test("only About asks while it is open; the offer is back when it closes", () => {
  const offer: DesktopUpdateNotice = { kind: "available", version: "1.0.1" };
  assert.equal(noticeHere(offer, { version: "1.0.1", about: true }), null);
  assert.equal(noticeHere(offer, { version: "1.0.1", about: false }), offer);
  assert.equal(noticeHere(offer, null), offer);
  const current: DesktopUpdateNotice = { kind: "current" };
  assert.equal(noticeHere(current, { version: "1.0.1", about: true }), current);
  // About has nothing to show yet, so the failure stays here.
  const failed: DesktopUpdateNotice = { kind: "failed", version: "1.0.1" };
  assert.equal(noticeHere(failed, { version: null, about: true }), failed);
});

test("a second check while one runs is ignored", async () => {
  let calls = 0;
  const shown: DesktopUpdateNotice[] = [];
  const { checkNow } = updateActions(() => async () => { calls++; return null; }, (n) => shown.push(n));
  await Promise.all([checkNow(), checkNow()]);
  assert.equal(calls, 1);
  assert.deepEqual(shown, [{ kind: "checking" }, { kind: "current" }]);
});

test("a box on screen takes clicks in every cell it touches, clipped to the window", () => {
  const bits = new Array<number>(16).fill(0);
  markBox(bits, 4, 4, { left: 30, top: 60, right: 60, bottom: 500 }, 100, 100);
  assert.deepEqual(bits, [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0]);
});
