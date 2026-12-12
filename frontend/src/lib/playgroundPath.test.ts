import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { RichMarkdown } from "./MarkdownRenderer";
import { playgroundArtifactIdFrom, playgroundArtifactLinkPath, playgroundArtifactPath } from "./playgroundPath";

const here = "https://app.example.com/chat/dash";
const id = "pg_01M9KQJABYPVV1F2WQFSV6V3KN";

test("the receipt link round-trips to the artifact id", () => {
  const path = playgroundArtifactPath(id);
  assert.equal(path, `/bots/playground?open=${id}`);
  assert.equal(playgroundArtifactIdFrom(new URL(path, here).searchParams), id);
});

test("only a same-origin Playground link naming an artifact is recognised", () => {
  assert.equal(playgroundArtifactLinkPath(`/bots/playground?open=${id}`, here), `/bots/playground?open=${id}`);
  assert.equal(playgroundArtifactLinkPath(`https://app.example.com/bots/playground/?open=${id}`, here),
    `/bots/playground?open=${id}`);
  assert.equal(playgroundArtifactLinkPath(`https://evil.example.net/bots/playground?open=${id}`, here), null);
  assert.equal(playgroundArtifactLinkPath("/bots/playground", here), null);
  assert.equal(playgroundArtifactLinkPath("/bots/playground?open=../../x", here), null);
  assert.equal(playgroundArtifactLinkPath(`/tasks/board?open=${id}`, here), null);
});

test("a bot's artifact link renders as an in-app link, not a new tab", () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(RichMarkdown, { content: `Here it is: [Prototype](/bots/playground?open=${id})` })));
  assert.match(html, new RegExp(`<a href="/bots/playground\\?open=${id}" class="md-link">Prototype</a>`));
  const other = renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(RichMarkdown, { content: "[Docs](https://docs.example.org/)" })));
  assert.match(other, /target="_blank"/);
});
