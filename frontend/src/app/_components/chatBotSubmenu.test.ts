import assert from "node:assert/strict";
import { test } from "node:test";
import { chatBotSubmenu, chatSlugFromPath } from "./chatBotSubmenu";

const bots = [{ slug: "nova", name: "Nova" }, { slug: "caid", name: "" }, { slug: "a b", name: "Spaced" }];
const chatPage = { destinationKey: "chat", label: "Conversation" };

test("only the chat page gets a bot submenu", () => {
  assert.equal(chatBotSubmenu({ destinationKey: "tasks", label: "Tasks" }, bots, null, () => null, () => {}), null);
  assert.equal(chatBotSubmenu({ destinationKey: undefined, label: "X" } as never, bots, null, () => null, () => {}), null);
});

test("rows keep the given rail order, fall back to slug, and encode hrefs", () => {
  const menu = chatBotSubmenu(chatPage, bots, null, () => null, () => {})!;
  assert.equal(menu.label, "Conversation with a bot");
  assert.deepEqual(menu.entries.map((e) => [e.key, e.label, e.href]), [
    ["nova", "Nova", "/chat/nova"],
    ["caid", "caid", "/chat/caid"],
    ["a b", "Spaced", "/chat/a%20b"],
  ]);
});

test("marks the current bot and selects the picked one", () => {
  const picked: string[] = [];
  const menu = chatBotSubmenu(chatPage, bots, "caid", () => null, (slug) => picked.push(slug))!;
  assert.deepEqual(menu.entries.map((e) => e.current), [false, true, false]);
  menu.entries[2]!.onSelect?.();
  assert.deepEqual(picked, ["a b"]);
});

test("reads the bot slug from chat paths only", () => {
  assert.equal(chatSlugFromPath("/chat/nova"), "nova");
  assert.equal(chatSlugFromPath("/chat/a%20b/thread"), "a b");
  assert.equal(chatSlugFromPath("/chat/"), null);
  assert.equal(chatSlugFromPath("/tasks"), null);
  assert.equal(chatSlugFromPath("/chat/%E0"), "%E0");
});
