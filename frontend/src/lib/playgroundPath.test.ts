import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { RichMarkdown } from "./MarkdownRenderer";
import { artifactIdFromLink, playgroundArtifactIdFrom, playgroundArtifactPath } from "./playgroundPath";

const here = "https://app.example.com/chat/dash";
const id = "pg_01M9KQJABYPVV1F2WQFSV6V3KN";

test("the receipt link round-trips to the artifact id", () => {
  const path = playgroundArtifactPath(id);
  assert.equal(path, `/media/playground?open=${id}`);
  assert.equal(playgroundArtifactIdFrom(new URL(path, here).searchParams), id);
});

test("only a same-origin Playground link naming an artifact is recognised", () => {
  assert.equal(artifactIdFromLink(`/media/playground?open=${id}`, here), id);
  assert.equal(artifactIdFromLink(`https://app.example.com/media/playground/?open=${id}`, here), id);
  assert.equal(artifactIdFromLink(`https://evil.example.net/media/playground?open=${id}`, here), null);
  for (const old of ["/bots/playground", "/chat/playground"]) assert.equal(artifactIdFromLink(`${old}?open=${id}`, here), id, old);
  assert.equal(artifactIdFromLink("/media/playground", here), null);
  assert.equal(artifactIdFromLink("/media/playground?open=../../x", here), null);
  assert.equal(artifactIdFromLink(`/tasks/board?open=${id}`, here), null);
});

test("a bot's artifact link renders as an in-app link, not a new tab", () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(RichMarkdown, { content: `Here it is: [Prototype](/media/playground?open=${id})` })));
  assert.match(html, new RegExp(`<a href="/media/playground\\?open=${id}" class="md-link">Prototype</a>`));
  const other = renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(RichMarkdown, { content: "[Docs](https://docs.example.org/)" })));
  assert.match(other, /target="_blank"/);
});
