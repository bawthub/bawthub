import assert from "node:assert/strict";
import { test } from "node:test";
import { freeBotSlug, NEW_BOT_SLUG_MAX } from "@/lib/botSlug";
import { followedIdNote } from "./followedId";

const bots = [{ slug: "garden", name: "Garden" }];

test("a taken ID is numbered, within the length limit", () => {
  assert.equal(freeBotSlug("", new Set()), "");
  assert.equal(freeBotSlug("Garden", new Set(["garden", "garden-2"])), "garden-3");
  assert.equal(freeBotSlug("日本", new Set()), "bot");
  const long = "g".repeat(NEW_BOT_SLUG_MAX);
  assert.equal(freeBotSlug(long, new Set([long])).length, NEW_BOT_SLUG_MAX);
});

test("the note explains a numbered ID, and only that", () => {
  assert.equal(followedIdNote("Kitchen", "kitchen", bots), null);
  assert.equal(followedIdNote(" garden ", "garden-2", bots), "You already have a bot called Garden. This one's ID will be garden-2.");
  assert.equal(followedIdNote("Garden!", "garden-2", bots), "The ID garden is taken. This one's ID will be garden-2.");
});
