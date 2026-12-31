import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotPortrait } from "@/lib/bots/BotPortrait";
import { PortraitEditor } from "./PortraitEditor";

const editor = (hasPortrait: boolean) =>
  renderToStaticMarkup(createElement(PortraitEditor, { slug: "sample-bot", hasPortrait, onChanged: () => {} }));

test("the portrait row says where the picture shows and who gets it", () => {
  const none = editor(false);
  assert.match(none, /No portrait\. Shown on the profile and before calls\. Your image provider gets this picture/);
  assert.match(none, />Upload</);
  assert.doesNotMatch(none, />Remove</);
  const set = editor(true);
  assert.match(set, /Portrait set\./);
  assert.match(set, />Replace<[^]*>Remove</);
});

test("the big spots show the portrait, or the emoji for a bot without one", () => {
  const draw = (version: string | null) =>
    renderToStaticMarkup(createElement(BotPortrait, { slug: "sample-bot", version, className: "h-36 w-36", fallback: "🐰" }));
  assert.match(draw("abc123"), /h-36 w-36[^]*src="\/api\/llm\/profiles\/bot\/sample-bot\/portrait\?v=abc123"/);
  assert.equal(draw(null), "🐰");
});
