import assert from "node:assert/strict";
import test from "node:test";

import {
  ALL_RECIPIENT,
  addRecipientDraft,
  addressDraft,
  allowsAll,
  filterRecipients,
  messageableRecipients,
  parseDirectMessage,
  pickerOptions,
  queryMatchesAll,
  resolveRecipient,
} from "./parseDirectMessage";
import { isReservedSlashTrigger } from "@/lib/reservedSlashTriggers";

const BOTS = [
  { slug: "alpha", name: "Alpha" },
  { slug: "beta", name: "Bravo Beta" },
  { slug: "gamma-two", name: "Gamma" },
];

test("both aliases open the picker with an empty query", () => {
  for (const draft of ["/m", "/msg", "/M", "/MSG", "/m ", "/msg  "]) {
    const parsed = parseDirectMessage(draft, BOTS);
    assert.equal(parsed.kind, "picking", draft);
    if (parsed.kind === "picking") assert.equal(parsed.query, "");
  }
});

test("ordinary drafts and lookalike triggers are not direct messages", () => {
  for (const draft of ["", "hello", "/me too", "/mx", "/msgs", "/new", " /msg alpha hi", "msg alpha"]) {
    assert.equal(parseDirectMessage(draft, BOTS).kind, "none", draft);
  }
});

test("a recipient token without a following space is still picking", () => {
  const parsed = parseDirectMessage("/m alp", BOTS);
  assert.deepEqual(parsed, { kind: "picking", trigger: "m", query: "alp" });
  assert.equal(parseDirectMessage("/m alpha", BOTS).kind, "picking");
});

test("an exact slug or unique name followed by space addresses the bot", () => {
  assert.deepEqual(parseDirectMessage("/msg alpha hello there", BOTS), {
    kind: "addressed", trigger: "msg", recipient: "alpha", body: "hello there",
  });
  assert.deepEqual(parseDirectMessage("/m GAMMA ", BOTS), {
    kind: "addressed", trigger: "m", recipient: "gamma-two", body: "",
  });
});

test("the body keeps later lines once addressed", () => {
  const parsed = parseDirectMessage("/m beta line one\nline two", BOTS);
  assert.equal(parsed.kind, "addressed");
  if (parsed.kind === "addressed") assert.equal(parsed.body, "line one\nline two");
});

test("an unknown recipient never addresses anything", () => {
  assert.deepEqual(parseDirectMessage("/m nobody hi", BOTS), { kind: "picking", trigger: "m", query: "nobody" });
  // The pane's own bot is excluded by the caller, so it resolves as unknown.
  const others = BOTS.filter((b) => b.slug !== "alpha");
  assert.equal(parseDirectMessage("/m alpha hi", others).kind, "picking");
});

test("ambiguous display names do not resolve", () => {
  const dupes = [{ slug: "a1", name: "Twin" }, { slug: "a2", name: "Twin" }];
  assert.equal(resolveRecipient(dupes, "twin"), null);
  assert.equal(resolveRecipient(dupes, "a2")?.slug, "a2");
});

test("addressDraft round-trips through the parser", () => {
  const draft = addressDraft("msg", "beta");
  assert.equal(draft, "/msg beta ");
  assert.deepEqual(parseDirectMessage(draft, BOTS), { kind: "addressed", trigger: "msg", recipient: "beta", body: "" });
});

test("filtering ranks slug prefix, name prefix, then substrings", () => {
  const bots = [
    { slug: "zed", name: "Has Al Inside" },
    { slug: "xal", name: "Other" },
    { slug: "q", name: "Alan" },
    { slug: "alpha", name: "Alpha" },
  ];
  assert.deepEqual(filterRecipients(bots, "al").map((b) => b.slug), ["alpha", "q", "xal", "zed"]);
  assert.deepEqual(filterRecipients(bots, "").map((b) => b.slug), ["zed", "xal", "q", "alpha"]);
  assert.deepEqual(filterRecipients(bots, "nope"), []);
});

test("msg and m are reserved for custom slash commands", () => {
  for (const t of ["msg", "m", "/M", " MSG "]) assert.equal(isReservedSlashTrigger(t), true, t);
  for (const t of ["mail", "msgs", "tail"]) assert.equal(isReservedSlashTrigger(t), false, t);
});

test("recipients exclude the pane's bot and protected bots", () => {
  const roster = [
    { slug: "here", name: "Here", tags: [] },
    { slug: "open", name: "Open", tags: ["coder"] },
    { slug: "secret", name: "Secret", tags: ["private"] },
    { slug: "legacy", name: "Legacy", tags: [], include_in_global_search: false },
    { slug: "unknown", name: "Unknown", tags: null },
  ];
  const allowed = messageableRecipients(roster, "here");
  assert.deepEqual(allowed.map((b) => b.slug), ["open"]);
  assert.equal(parseDirectMessage("/m secret hi", allowed).kind, "picking");
});

test("/msg all addresses every bot only when offered and no bot is named all", () => {
  assert.equal(allowsAll(BOTS, 2), true);
  assert.equal(allowsAll(BOTS, 0), false);
  assert.deepEqual(parseDirectMessage("/msg all does this work?", BOTS, true), {
    kind: "addressed", trigger: "msg", recipient: ALL_RECIPIENT, body: "does this work?",
  });
  assert.deepEqual(parseDirectMessage("/m ALL hi", BOTS, true), {
    kind: "addressed", trigger: "m", recipient: ALL_RECIPIENT, body: "hi",
  });
  // Not offered: stays a picker query, as before.
  assert.deepEqual(parseDirectMessage("/msg all hi", BOTS), { kind: "picking", trigger: "msg", query: "all" });
  // A real bot named "all" keeps the token.
  const withAll = [...BOTS, { slug: "all", name: "Allie" }];
  assert.equal(allowsAll(withAll, 3), false);
  assert.deepEqual(parseDirectMessage("/msg all hi", withAll, false), {
    kind: "addressed", trigger: "msg", recipient: "all", body: "hi",
  });
});

test("all leads only on an empty query or the full word, never ahead of a bot being typed", () => {
  const bots = ["al", "alpha"];
  assert.deepEqual(pickerOptions(bots, "", true), [ALL_RECIPIENT, "al", "alpha"]);
  assert.deepEqual(pickerOptions(bots, "ALL", true), [ALL_RECIPIENT, "al", "alpha"]);
  // "/m al" + Tab must still pick Al, not broadcast.
  assert.deepEqual(pickerOptions(bots, "al", true), ["al", "alpha", ALL_RECIPIENT]);
  assert.deepEqual(pickerOptions(bots, "a", true), ["al", "alpha", ALL_RECIPIENT]);
  assert.deepEqual(pickerOptions(bots, "alp", true), ["al", "alpha"]);
  assert.deepEqual(pickerOptions(bots, "", false), ["al", "alpha"]);
});

test("the all option matches an empty or all-prefix query", () => {
  for (const q of ["", "a", "Al", "all"]) assert.equal(queryMatchesAll(q), true, q);
  for (const q of ["alpha", "b", "alls"]) assert.equal(queryMatchesAll(q), false, q);
});

// Scope add: a comma list sends the one message to each named bot.
test("a comma list addresses several bots, spaces around commas allowed", () => {
  assert.deepEqual(parseDirectMessage("/msg alpha,beta hi both", BOTS), {
    kind: "addressed", trigger: "msg", recipient: "alpha", recipients: ["alpha", "beta"], body: "hi both",
  });
  assert.deepEqual(parseDirectMessage("/m alpha , Gamma\tsecond line?", BOTS), {
    kind: "addressed", trigger: "m", recipient: "alpha", recipients: ["alpha", "gamma-two"], body: "second line?",
  });
  // Named twice is one bot: an ordinary single /msg.
  assert.deepEqual(parseDirectMessage("/msg alpha,ALPHA hi", BOTS), {
    kind: "addressed", trigger: "msg", recipient: "alpha", body: "hi",
  });
});

test("an unfinished or unknown name in a list keeps picking, with the bots before it", () => {
  assert.deepEqual(parseDirectMessage("/msg alpha,", BOTS), { kind: "picking", trigger: "msg", query: "", chosen: ["alpha"] });
  assert.deepEqual(parseDirectMessage("/msg alpha, be", BOTS), { kind: "picking", trigger: "msg", query: "be", chosen: ["alpha"] });
  assert.deepEqual(parseDirectMessage("/msg alpha,nobody hi", BOTS), { kind: "picking", trigger: "msg", query: "nobody", chosen: ["alpha"] });
  assert.deepEqual(parseDirectMessage("/msg nobody,alpha hi", BOTS), { kind: "picking", trigger: "msg", query: "nobody" });
  // "all" is never a member of a list.
  assert.equal(parseDirectMessage("/msg alpha,all hi", BOTS, true).kind, "picking");
});

test("adding a bot rebuilds the list, open for more or ready for the message", () => {
  assert.equal(addRecipientDraft("msg", [], "alpha", true), "/msg alpha,");
  assert.equal(addRecipientDraft("msg", ["alpha"], "beta", false), "/msg alpha,beta ");
  assert.equal(addRecipientDraft("m", ["alpha", "beta"], "alpha", false), "/m beta,alpha ");
  assert.deepEqual(parseDirectMessage(addRecipientDraft("msg", ["alpha"], "beta", false), BOTS), {
    kind: "addressed", trigger: "msg", recipient: "alpha", recipients: ["alpha", "beta"], body: "",
  });
});
