import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PortraitEditor } from "./PortraitEditor";

test("the portrait box reads the bot's own portrait and says what it is for", () => {
  const html = renderToStaticMarkup(createElement(PortraitEditor, { slug: "sample-bot" }));
  assert.match(html, /src="\/api\/llm\/profiles\/bot\/sample-bot\/portrait\?v=0"/);
  assert.match(html, /selfies/);
  assert.match(html, /needs an image provider/);
  assert.match(html, /Checking…/);
  assert.match(html, /disabled=""[^>]*>Upload</);
  assert.doesNotMatch(html, />Remove</);
});
