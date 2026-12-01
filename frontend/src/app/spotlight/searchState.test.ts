import assert from "node:assert/strict";
import test from "node:test";
import { resolveSources, resultKey, sortSearchResults, SOURCE_IDS } from "./searchState";

test("source migration adds locations and sessions while keeping legacy choices", () => {
  assert.deepEqual(resolveSources(undefined, ["messages"]), ["locations", "sessions", "messages"]);
  assert.deepEqual(resolveSources(undefined, undefined, ["locations", "tasks"]), ["locations", "sessions", "tasks"]);
  assert.deepEqual(resolveSources(["tasks"], undefined, ["locations", "messages"]), ["tasks"]);
  assert.deepEqual(resolveSources(undefined, undefined), SOURCE_IDS);
  assert.deepEqual(resolveSources(["tasks"], ["messages"]), ["tasks"]);
});

test("malformed, empty and obsolete source selections recover safely", () => {
  for (const value of [null, {}, [], ["retired"], "tasks", [42]]) assert.deepEqual(resolveSources(value, undefined), SOURCE_IDS);
  assert.deepEqual(resolveSources(["messages", "messages", "invalid"], undefined), ["messages"]);
});

test("sort never mutates provider output and uses seconds or ISO dates", () => {
  const items = [
    { id: "b", title: "Bravo", href: "/b", timestamp: 200 },
    { id: "a", title: "Alpha", href: "/a", timestamp: "1970-01-01T00:01:40Z" },
  ];
  assert.deepEqual(sortSearchResults(items, "oldest").map((item) => item.id), ["a", "b"]);
  assert.deepEqual(sortSearchResults(items, "recent").map((item) => item.id), ["b", "a"]);
  assert.deepEqual(sortSearchResults(items, "title").map((item) => item.id), ["a", "b"]);
  assert.deepEqual(items.map((item) => item.id), ["b", "a"]);
  assert.equal(sortSearchResults(items, "relevance"), items);
});

test("keyboard result identity is provider qualified, not a changing array offset", () => {
  const result = { id: "shared", title: "Test", href: "/" };
  assert.notEqual(resultKey("tasks", result), resultKey("messages", result));
});
