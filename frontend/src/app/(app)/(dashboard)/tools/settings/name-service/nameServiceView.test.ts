import type { IssuedName } from "@/lib/wire/settings";
import assert from "node:assert/strict";
import test from "node:test";
import { filterNames, invalidWords, nameFacts, nameParts, parseWords, problemText, sortNames, when } from "./nameServiceView";

const row = (name: string, status: IssuedName["status"], created: number, extra: Partial<IssuedName> = {}): IssuedName => ({
  id: `i-${"a".repeat(32)}`, name, aliases: [], status, created, seen: null, country: null, ip: null, reason: null, changed: null, ...extra,
});

test("word lists take lines or commas, lowercased and deduplicated", () => {
  assert.deepEqual(parseWords("Bank\n google, bank ,\n\nlogin"), ["bank", "google", "login"]);
  assert.deepEqual(invalidWords(["bank", "no spaces", "-x", "ok-1"]), ["no spaces", "-x"]);
});

test("names sort active, suspended, deleted, newest first; search covers aliases, address and country", () => {
  const names = [row("old.x", "active", 1), row("gone.x", "deleted", 9), row("new.x", "active", 5),
    row("held.x", "suspended", 3, { aliases: ["first.x"], ip: "10.0.0.9", country: "DE" })];
  assert.deepEqual(sortNames(names).map((n) => n.name), ["new.x", "old.x", "held.x", "gone.x"]);
  assert.deepEqual(filterNames(names, "first").map((n) => n.name), ["held.x"]);
  assert.deepEqual(filterNames(names, "10.0.0.9").map((n) => n.name), ["held.x"]);
  assert.deepEqual(filterNames(names, "de").map((n) => n.name), ["held.x"]);
  assert.equal(filterNames(names, " ").length, 4);
});

test("problems read as sentences, with a fallback", () => {
  assert.match(problemText("rejected"), /admin token/);
  assert.match(problemText("weird"), /Something went wrong/);
  assert.equal(when(null), "—");
  assert.equal(when(1_000_000 - 30 * 60_000, 1_000_000), "30 min ago");
});

test("names split before the domain, auto-made ids are middle-truncated, and only filled facts show", () => {
  assert.deepEqual(nameParts("nova-probe.bawthub.net", "bawthub.net"), { label: "nova-probe", domain: ".bawthub.net" });
  assert.deepEqual(nameParts(`i-${"0123456789abcdef".repeat(2)}.bawthub.net`, ".bawthub.net"),
    { label: "i-012345…cdef", domain: ".bawthub.net" });
  assert.deepEqual(nameParts("other.example", "bawthub.net"), { label: "other.example", domain: "" });
  assert.deepEqual(nameFacts(row("a.x", "active", 1_000_000, { country: "US" }), 1_000_000), [["Created", "just now"], ["Country", "US"]]);
  assert.deepEqual(nameFacts({ ...row("a.x", "active", 0), created: null }), []);
});
