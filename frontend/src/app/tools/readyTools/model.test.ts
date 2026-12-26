import assert from "node:assert/strict";
import test from "node:test";
import type { BotRecord } from "@/lib/useBots";
import type { BotReadyTools, ReadyTool, SharedLists, ToolCatalog } from "./api";
import { applyChange, defaultForTag, indexCatalog, listDiff, longestList, mostLookedUp, readable, rowText, sentence, shownUnder, toggleChange, usable } from "./model";

const tool = (name: string, sources: string[], on = true): ReadyTool => ({ name, title: readable(name), summary: null, sources, on });
const bot = (...tools: ReadyTool[]): BotReadyTools => ({
  bot: "sample", kind: "claude", supported: true, reason: null, local_model: false, max: 30, tools, left_out: [], changed: false,
});
const entry = (name: string, lookups = 0) => ({ name, title: readable(name), summary: "Does a thing", tokens: 100, lookups });
const catalog: ToolCatalog = {
  supported: true, reason: null, off: { gated: "Working memory is off for this bot." }, lookup_days: 30,
  servers: [
    { id: "bawthub", name: "BawtHub", status: "ok", reason: null, warning: null, tools: [entry("alpha", 3), entry("beta", 9), entry("gated")] },
    { id: "files", name: "Files", status: "unavailable", reason: "It timed out.", warning: null, tools: [] },
  ],
};
const lists: SharedLists = {
  max: 3,
  defaults: { chat: { tools: ["alpha", "chat_only"], changed: false }, claude: { tools: ["alpha", "beta"], changed: false } },
  tags: { helper: ["gamma"], other: ["delta"] },
};
const record = (slug: string, tags: string[], agent_backend: string | null = "claude-code"): BotRecord => ({ slug, name: slug, tags, agent_backend });

test("a tool on several lists is shown once: default, then tag, then the bot's own", () => {
  assert.equal(shownUnder(tool("a", ["bot", "tag:helper", "default"])), "default");
  assert.equal(shownUnder(tool("a", ["bot", "tag:helper"])), "tag:helper");
  assert.equal(shownUnder(tool("a", ["bot"])), "bot");
});

test("unticking a pick removes it; unticking an inherited tool only switches it off here", () => {
  const before = bot(tool("mine", ["bot"]), tool("given", ["default"]));
  assert.deepEqual(toggleChange(before, "mine", false), { remove: ["mine"] });
  assert.deepEqual(toggleChange(before, "given", false), { switch_off: ["given"] });
  assert.deepEqual(toggleChange(before, "fresh", true), { add: ["fresh"] });

  const off = applyChange(before, { switch_off: ["given"], remove: ["mine"] });
  assert.deepEqual(off.tools.map((t) => [t.name, t.on]), [["given", false]]);
  assert.equal(off.changed, true);
  assert.equal(applyChange(off, { switch_on: ["given"] }).changed, false);
});

test("a row says why its tool can't be used", () => {
  const index = indexCatalog(catalog);
  assert.deepEqual(rowText(tool("alpha", ["bot"]), "Sample", catalog, index), { title: "Alpha", note: "Does a thing", problem: false });
  assert.match(rowText(tool("files__read", ["bot"]), "Sample", catalog, index).note, /Files isn’t answering, so Sample/);
  assert.equal(rowText(tool("gated", ["bot"]), "Sample", catalog, index).note, catalog.off.gated);
  assert.equal(rowText(tool("gone", ["bot"]), "these bots", catalog, index).note, "These bots can’t use this tool");
  // Before the live list arrives nothing is called broken.
  assert.equal(rowText(tool("files__read", ["bot"]), "Sample", undefined, new Map()).problem, false);
});

test("the most looked-up tools not already ready come first", () => {
  assert.deepEqual(mostLookedUp(catalog, () => false), ["beta", "alpha"]);
  assert.deepEqual(mostLookedUp(catalog, (name) => name === "beta"), ["alpha"]);
});

test("a shared list is full when any bot it reaches would be", () => {
  const bots = [record("one", ["helper"]), record("two", ["helper", "other"]), record("three", [], "codex"), record("four", [], null)];
  assert.deepEqual(longestList({ kind: "tag", slug: "helper" }, ["gamma"], lists, bots), { bot: bots[1], count: 4 });
  // Tools a bot gets twice count once, and the draft replaces the saved list.
  assert.equal(longestList({ kind: "tag", slug: "helper" }, ["alpha", "delta"], lists, bots).count, 3);
  assert.deepEqual(longestList({ kind: "default", slug: "chat" }, ["alpha"], lists, bots), { bot: null, count: 1 });
});

test("a tag's picker locks what the defaults of its bots all give", () => {
  assert.deepEqual(defaultForTag("helper", lists, [record("one", ["helper"])]), ["alpha", "beta"]);
  assert.deepEqual(defaultForTag("helper", lists, [record("one", ["helper"]), record("two", ["helper"], null)]), ["alpha"]);
  assert.deepEqual(defaultForTag("helper", lists, []), ["alpha"]);
});

test("a save names only what changed", () => {
  assert.deepEqual(listDiff(["a", "b"], ["b", "c"]), { add: ["c"], remove: ["a"] });
});

test("a tool the bot can't use now isn't counted as ready", () => {
  const index = indexCatalog(catalog);
  assert.deepEqual(usable(["alpha", "gated", "files__read", "gone"], catalog, index), ["alpha"]);
  assert.deepEqual(usable(["alpha", "gated"], undefined, new Map()), ["alpha", "gated"]);
});

test("a server's reason reads as a sentence", () => {
  assert.equal(sentence("the server did not answer in time"), "The server did not answer in time.");
  assert.equal(sentence("Already one."), "Already one.");
  assert.equal(sentence(" "), "");
});
