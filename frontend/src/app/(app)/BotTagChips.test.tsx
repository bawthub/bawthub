import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BotTagChips } from "./BotTagChips";

// TASK-1925: the bot-bar popup shows assigned tags as read-only chips.

test("renders each assigned tag as a chip, in the API's sorted order", () => {
  const html = renderToStaticMarkup(<BotTagChips bot={{ tags: ["coder", "reviewer"] }} />);
  assert.match(html, /aria-label="Tags"/);
  assert.deepEqual([...html.matchAll(/<li[^>]*>([^<]+)<\/li>/g)].map((m) => m[1]), ["coder", "reviewer"]);
});

test("grant tags reuse the gold grant treatment; ordinary tags do not", () => {
  const html = renderToStaticMarkup(<BotTagChips bot={{ tags: ["approve_ops", "arbiter"] }} />);
  assert.match(html, /grant-gold-panel[^>]*><span class="grant-gold-text[^"]*">approve_ops<\/span>/);
  assert.equal(html.match(/grant-gold-panel/g)?.length, 1);
});

test("TASK-1971: ordinary tags are colored, a catalog color is used, gold stays unique", () => {
  const plain = renderToStaticMarkup(<BotTagChips bot={{ tags: ["approve_ops", "arbiter", "coder"] }} />);
  assert.doesNotMatch(plain, /bg-white\/\[0\.05\]/);
  assert.equal(plain.match(/grant-gold-panel/g)?.length, 1);
  const chosen = renderToStaticMarkup(
    <BotTagChips bot={{ tags: ["coder"] }} catalog={[{ slug: "coder", kind: "role", color: "rose" }]} />);
  assert.match(chosen, /<li[^>]*class="[^"]*text-rose-200[^"]*"[^>]*>coder<\/li>/);
});

test("no tags or unreadable tags leave no empty section", () => {
  assert.equal(renderToStaticMarkup(<BotTagChips bot={{ tags: [] }} />), "");
  assert.equal(renderToStaticMarkup(<BotTagChips bot={{ tags: null }} />), "");
  assert.equal(renderToStaticMarkup(<BotTagChips bot={{}} />), "");
});
