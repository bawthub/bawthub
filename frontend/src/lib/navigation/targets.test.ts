import assert from "node:assert/strict";
import test from "node:test";
import { findNavigationDestination } from "./catalog";
import { parseNavigationFavoriteTargets, resolveNavigationFavorites } from "./favorites";
import { DEFAULT_NAVIGATION_PAYLOAD } from "./home";
import {
  navigationTargetIdentity, navigationTargetMatchesHref, normalizeSiteHref,
  parseNavigationTarget, resolveNavigationTarget, targetFromHref, toggleNavigationFavorite,
} from "./targets";
import type { NavigationTarget } from "./types";

const catalog = DEFAULT_NAVIGATION_PAYLOAD.catalog;
const destination = (destinationKey: string, extras: Partial<Extract<NavigationTarget, { kind: "DESTINATION" }>> = {}): NavigationTarget =>
  ({ kind: "DESTINATION", destinationKey, ...extras });

for (const [name, href, expected] of [
  ["plain catalog page", "/bots", destination("bots")],
  ["parameterized route", "/chat/Snark%20%26%20Co", destination("chat.bot", { params: { bot: "Snark & Co" } })],
  ["alias URL", "/tasks/projects", destination("tasks.projects")],
  ["alias with destination search", "/ops/approvals?tab=operations", destination("ops.approvals", { search: "?tab=operations" })],
  ["alias query merged with the visitor's", "/tools/ops?x=1", destination("ops.approvals", { search: "?tab=operations&x=1" })],
  ["repeated visitor keys on a canonical route", "/repos?scope=turn&turn=t1&turn=t2", destination("repos", { search: "?scope=turn&turn=t1&turn=t2" })],
  ["repeated visitor keys on an alias", "/tools/ops?x=1&x=2&tab=mine", destination("ops.approvals", { search: "?x=1&x=2&tab=mine" })],
  ["query and hash", "/bots?tab=active#list", destination("bots", { search: "?tab=active", hash: "#list" })],
  ["trailing slash", "/bots/", destination("bots")],
  ["uncatalogued path", "/future/workspace?mode=focus#top", { kind: "PATH", path: "/future/workspace?mode=focus#top" }],
  ["uncatalogued child of catalog", "/chat/snark/threads", { kind: "PATH", path: "/chat/snark/threads" }],
] as const) {
  test(`bookmark target: ${name}`, () => {
    assert.deepEqual(targetFromHref(href, catalog), expected);
    assert.deepEqual(targetFromHref(normalizeSiteHref(href)!, catalog), expected);
  });
}

for (const href of ["//evil.example", "/\\evil.example", "https://elsewhere.example/chat", "javascript:alert(1)", "/\nevil.example"]) {
  test(`bookmark rejects unsafe URL ${JSON.stringify(href)}`, () => {
    assert.equal(normalizeSiteHref(href, "https://dev.bawthub.com"), null);
    assert.equal(targetFromHref(href, catalog, "https://dev.bawthub.com"), null);
  });
}

test("same-origin absolute URL retains path, search and hash", () => {
  assert.equal(normalizeSiteHref("https://dev.bawthub.com/chat/snark/?tab=x#message", "https://dev.bawthub.com"), "/chat/snark?tab=x#message");
});

test("catalog matcher scores routes and returns decoded params for title and target", () => {
  assert.deepEqual(findNavigationDestination("/chat/snark")?.matchedParams, { bot: "snark" });
  assert.equal(findNavigationDestination("/chat/snark/threads")?.key, "chat.bot");
  assert.equal(findNavigationDestination("/chat/snark/threads", catalog, true), undefined);
  assert.equal(findNavigationDestination("/tasks/projects", catalog, true)?.key, "tasks.projects");
});

test("toggle on/off/on keeps one identity and stores no automatic label", () => {
  const target = targetFromHref("/chat/snark?view=compact#new", catalog)!;
  const on = toggleNavigationFavorite([], target, "favorite-one");
  assert.deepEqual(on, [{ id: "favorite-one", target }]);
  assert.deepEqual(toggleNavigationFavorite(on, target), []);
  const again = toggleNavigationFavorite(toggleNavigationFavorite(on, target), target, "favorite-two");
  assert.equal(again.length, 1);
  assert.equal(navigationTargetIdentity(again[0]!.target), navigationTargetIdentity(on[0]!.target));
});

test("alias and canonical URLs dedupe to one favorite and highlight either URL", () => {
  const alias = targetFromHref("/tasks/projects", catalog)!;
  const canonical = targetFromHref("/tasks/projects", catalog)!;
  assert.equal(navigationTargetIdentity(alias), navigationTargetIdentity(canonical));
  const added = toggleNavigationFavorite([], alias, "favorite-projects");
  assert.deepEqual(toggleNavigationFavorite(added, canonical), []);
  assert.equal(navigationTargetMatchesHref(alias, "/tasks/projects", DEFAULT_NAVIGATION_PAYLOAD), true);
  assert.equal(navigationTargetMatchesHref(canonical, "/tasks/projects", DEFAULT_NAVIGATION_PAYLOAD), true);
});

for (const [favorite, current, active] of [
  ["/bots", "/bots/deeper", true],
  ["/bots", "/ops/bots-other", false],
  ["/bots?tab=active#top", "/bots?tab=active#top", true],
  ["/bots?tab=active#top", "/bots?tab=other#top", false],
  ["/bots?tab=active#top", "/bots?tab=active#other", false],
  ["/", "/ops", false],
] as const) {
  test(`active favorite ${favorite} against ${current}`, () => {
    assert.equal(navigationTargetMatchesHref(targetFromHref(favorite, catalog)!, current, DEFAULT_NAVIGATION_PAYLOAD), active);
  });
}

test("shared parser rejects PATH for admin and accepts it for per-user lists", () => {
  const target = { kind: "PATH", path: "/somewhere/?tab=one" };
  assert.equal(parseNavigationTarget(target), null);
  assert.deepEqual(parseNavigationTarget(target, { allowPath: true }), { kind: "PATH", path: "/somewhere?tab=one" });
  assert.equal(parseNavigationTarget({ kind: "DESTINATION", destinationKey: "chat.bot" }), null);
  assert.deepEqual(resolveNavigationTarget({ kind: "PATH", path: "/somewhere" }, DEFAULT_NAVIGATION_PAYLOAD)?.href, "/somewhere");
});

test("new-shape favorites parse, dedupe and resolve without an old-shape reader", () => {
  const stored = [
    { id: "a", target: destination("bots") },
    { id: "b", target: destination("bots"), label: "duplicate" },
    { id: "c", target: { kind: "PATH", path: "/future" }, label: "Later" },
    { key: "ops.system" },
    { id: "old-path", path: "/bots", orphaned: true },
  ];
  const parsed = parseNavigationFavoriteTargets(JSON.stringify(stored));
  assert.deepEqual(parsed, [stored[0], stored[2]]);
  assert.deepEqual(resolveNavigationFavorites(parsed, DEFAULT_NAVIGATION_PAYLOAD).map(({ label, href }) => ({ label, href })), [
    { label: "Bots", href: "/bots" }, { label: "Later", href: "/future" },
  ]);
});
