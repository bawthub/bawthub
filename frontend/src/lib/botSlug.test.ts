import { strict as assert } from "node:assert";
import { test } from "node:test";
import { BOT_SLUG_RE, botSlugFromName, idForName, isNewBotSlug } from "./botSlug";

test("a name suggests a usable bot ID", () => {
  assert.equal(botSlugFromName("  José's 2nd Garden Helper! "), "joses-2nd-garden-helper");
  assert.equal(botSlugFromName("42 Things"), "42-things");
  assert.equal(botSlugFromName("My_Bot"), "my_bot");
  assert.equal(botSlugFromName("花"), "");
  assert.equal(botSlugFromName(`${"a".repeat(41)} b`), "a".repeat(41));
  assert.equal(botSlugFromName("a".repeat(80)), "a".repeat(42));
});

test("a new ID follows the server's 2–42 rule; saved one-letter and longer IDs still count as bot IDs", () => {
  for (const ok of ["ab", "3d", "my_bot-2", "a".repeat(42)]) assert.ok(isNewBotSlug(ok), ok);
  for (const bad of ["", "a", "-ab", "_ab", "Ab", "a b", "a".repeat(43)]) assert.ok(!isNewBotSlug(bad), bad);
  for (const saved of ["a", "a".repeat(64)]) assert.ok(BOT_SLUG_RE.test(saved), saved);
});

test("a bot's ID changes with its name only when the name means another ID", () => {
  assert.equal(idForName("test-bot", "Garden Helper"), "garden-helper");
  for (const same of ["Test Bot", "TestBot"]) assert.equal(idForName("test-bot", same), null, same);
  assert.equal(idForName("test-bot", "花"), null);
});
