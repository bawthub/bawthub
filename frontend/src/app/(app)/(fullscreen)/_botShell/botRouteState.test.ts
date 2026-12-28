import assert from "node:assert/strict";
import { test } from "node:test";
import { aliasRedirectPath, botAliasTarget, botRouteState, currentBotId } from "./botRouteState";

const bots = [{ slug: "al" }, { slug: "dash" }];

test("a known slug is valid even while the catalog refetches", () => {
  assert.equal(botRouteState("dash", bots, false, false), "valid");
  assert.equal(botRouteState("dash", bots, true, false), "valid");
});

test("an unknown slug fails closed instead of falling back to another bot", () => {
  assert.equal(botRouteState("grok", bots, false, false), "unknown");
});

test("unknown slugs wait for the catalog rather than mounting optimistically", () => {
  assert.equal(botRouteState("grok", [], true, false), "loading");
  assert.equal(botRouteState("grok", bots, true, false), "loading");
});

test("a failed or empty catalog is unavailable, never a silent fallback", () => {
  assert.equal(botRouteState("al", [], false, true), "unavailable");
  assert.equal(botRouteState("al", [], false, false), "unavailable");
});

const renamed = [{ slug: "al", aliases: [] }, { slug: "fixture-new", aliases: ["fixture_old"] }];

test("a retired slug llm-bawt recorded resolves to its bot, cleaned forms included", () => {
  assert.equal(botRouteState("fixture_old", renamed, false, false), "alias");
  assert.equal(botRouteState("Fixture_Old", renamed, false, false), "alias");
  assert.equal(botAliasTarget("fixture_old", renamed), "fixture-new");
  assert.equal(botAliasTarget("nosuch", renamed), null);
  assert.equal(botAliasTarget("fixture@_old", renamed), null, "a connected install's bot is not ours");
});

test("a live slug wins over any alias, and unmatched slugs still fail closed", () => {
  assert.equal(botRouteState("al", renamed, false, false), "valid");
  assert.equal(botRouteState("nosuch", renamed, false, false), "unknown");
});

test("unreadable aliases make an unmatched slug unavailable, never unknown", () => {
  const unread = [{ slug: "al", aliases: null }, { slug: "fixture-new", aliases: null }];
  assert.equal(botRouteState("fixture_old", unread, false, false), "unavailable");
  assert.equal(botRouteState("al", unread, false, false), "valid");
});

test("the redirect keeps the path tail, query and hash", () => {
  assert.equal(aliasRedirectPath("/chat/fixture_old", "?thread=t1", "#m2", "fixture-new"), "/chat/fixture-new?thread=t1#m2");
  assert.equal(aliasRedirectPath("/voice/fixture_old/x", "", "", "fixture-new"), "/voice/fixture-new/x");
});

test("a saved old ID becomes the bot's new one; a live or unknown ID stays", () => {
  assert.equal(currentBotId("fixture_old", renamed), "fixture-new");
  assert.equal(currentBotId("al", renamed), "al");
  assert.equal(currentBotId("nosuch", renamed), "nosuch");
});
