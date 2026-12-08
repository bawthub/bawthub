import assert from "node:assert/strict";
import test from "node:test";
import { updateCommands, updateHeadline } from "./updatesView";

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
