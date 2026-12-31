import assert from "node:assert/strict";
import test from "node:test";
import { authorParam, describeMessageFilters, hasMessageFilters, highlightRange, parseMessageQuery, setMessageFilter, stripMessageFilters } from "./messageQuery";

const context = { botSlugs: ["byte", "nova", "public-fixture"], userId: "operator" };

test("plain text has no filters", () => {
  assert.deepEqual(parseMessageQuery("TASK-658 watchdog", context), { text: "TASK-658 watchdog" });
  assert.equal(hasMessageFilters("TASK-658 watchdog"), false);
});

test("a known bot slug resolves to a bot author; anything else is a user", () => {
  assert.deepEqual(parseMessageQuery("from:Byte needle", context).author, { type: "bot", id: "byte" });
  assert.deepEqual(parseMessageQuery("from:public-fixture", context).author, { type: "bot", id: "public-fixture" });
  assert.deepEqual(parseMessageQuery("from:operator", context).author, { type: "user", id: "operator" });
  assert.deepEqual(parseMessageQuery("from:me", context).author, { type: "user", id: "operator" });
});

test("explicit prefixes skip lookup, so a user can share a bot's name", () => {
  assert.deepEqual(parseMessageQuery("from:user:byte", context).author, { type: "user", id: "byte" });
  assert.deepEqual(parseMessageQuery("from:bot:ghost", context).author, { type: "bot", id: "ghost" });
  assert.equal(authorParam({ type: "bot", id: "byte" }), "bot:byte");
});

test("tokens are stripped from text in any position; in: is lowercased", () => {
  const parsed = parseMessageQuery("deploy  in:Nova from:byte  failed", context);
  assert.deepEqual(parsed, { text: "deploy failed", author: { type: "bot", id: "byte" }, inBot: "nova" });
  assert.equal(describeMessageFilters(parsed), "From byte · In nova");
  assert.equal(describeMessageFilters(parseMessageQuery("from:operator", context)), "From user operator");
});

test("filter-only queries keep empty text; a word containing from: is not a token", () => {
  assert.deepEqual(parseMessageQuery("in:byte", context), { text: "", inBot: "byte" });
  assert.equal(parseMessageQuery("datefrom:x", context).text, "datefrom:x");
  assert.equal(hasMessageFilters("datefrom:x"), false);
});

test("empty values are dropped while typing; repeats are last-wins", () => {
  assert.deepEqual(parseMessageQuery("needle from:", context), { text: "needle" });
  assert.equal(hasMessageFilters("needle from:"), false);
  assert.deepEqual(parseMessageQuery("from:byte from:nova in:a in:b", context),
    { text: "", author: { type: "bot", id: "nova" }, inBot: "b" });
});

test("from:me without a selected user is an error, not an unfiltered search", () => {
  const parsed = parseMessageQuery("from:me needle", { ...context, userId: null });
  assert.equal(parsed.author, undefined);
  assert.match(parsed.error ?? "", /Select a user/);
  assert.equal(hasMessageFilters("from:me needle"), true);
});

test("facet writes replace, append or remove the token and round-trip through the parser", () => {
  assert.equal(setMessageFilter("deploy", "from", "byte"), "deploy from:byte");
  assert.equal(setMessageFilter("from:nova deploy from:x", "from", "me"), "deploy from:me");
  assert.equal(setMessageFilter("deploy in:snark from:me", "in", null), "deploy from:me");
  assert.equal(setMessageFilter("in:snark", "in", null), "");
  // The other key and lookalike words are untouched.
  assert.equal(setMessageFilter("datefrom:x in:byte", "from", "operator"), "datefrom:x in:byte from:operator");
  const typed = parseMessageQuery(setMessageFilter(setMessageFilter("needle", "from", "me"), "in", "snark"), context);
  assert.deepEqual(typed, { text: "needle", author: { type: "user", id: "operator" }, inBot: "snark" });
});

test("filter tokens never highlight: only the free text does", () => {
  const body = 'I put "from:me" hover help in Spotlight';
  assert.equal(highlightRange(body, "from:me"), null);
  assert.equal(highlightRange(body, "in:nova from:me"), null);
  assert.deepEqual(highlightRange(body, "from:me hover"), [16, 21]);
  assert.deepEqual(highlightRange(body, "SPOTLIGHT in:nova"), [30, 39]);
  assert.equal(highlightRange(body, ""), null);
  assert.equal(stripMessageFilters("from:me  deploy in:nova"), parseMessageQuery("from:me  deploy in:nova", context).text);
});

test("a label: term never highlights", () => {
  assert.equal(highlightRange("a bot idea", 'label:"bot idea"'), null);
  assert.deepEqual(highlightRange("bot deploy", "label:bot deploy"), [4, 10]);
});
