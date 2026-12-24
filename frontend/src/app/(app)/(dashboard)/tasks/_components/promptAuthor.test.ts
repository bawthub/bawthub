import assert from "node:assert/strict";
import { test } from "node:test";
import { promptAuthorFrom, promptBot, promptLabel } from "./promptAuthor";

const label = (entity_type: string, entity_id: string) =>
  promptLabel(promptAuthorFrom({ entity_type, entity_id }), "Sam", (slug) => slug === "nova" ? "Nova" : undefined);

test("only the viewer's own prompt says You (TASK-3851)", () => {
  assert.equal(label("user", "sam"), "You");
  assert.equal(label("user", "alex"), "Alex");
  assert.equal(label("bot", "nova"), "Nova");
  assert.equal(label("bot", "gone-bot"), "Gone Bot");
  assert.equal(label("bot", "system"), "System");
  assert.equal(label("system", "approval-continuation:mcp"), "System");
});

test("only a bot author gets a bot icon", () => {
  const bot = (entity_type: string, entity_id: string) => promptBot(promptAuthorFrom({ entity_type, entity_id }));
  assert.deepEqual([bot("bot", "nova"), bot("bot", "system"), bot("user", "nova"), bot("system", "x"), promptBot(null)], ["nova", null, null, null, null]);
});

test("Setup's introduction is hidden, and an unknown author is never You", () => {
  assert.equal(label("system", "setup-orientation"), null);
  for (const raw of [null, undefined, {}, { entity_type: "user" }]) assert.equal(promptLabel(promptAuthorFrom(raw), "sam", () => undefined), "Prompt");
});
