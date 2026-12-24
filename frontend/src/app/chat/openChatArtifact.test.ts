import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Window } from "happy-dom";
import { viewerPane } from "./openChatArtifact";

/** The pane covered when the card in `from` is opened, by id. */
function covered(html: string, from: string): string | null {
  const { document } = new Window();
  document.body.innerHTML = html;
  const card = document.querySelector(`#${from} .card`) as unknown as Element;
  return viewerPane(card)?.id ?? null;
}
const card = '<p class="card"></p>';
const chat = (id: string, lead = false) => `<div id="${id}" data-chat-pane="${id}" ${lead ? "data-lead-pane" : ""}>${card}</div>`;
const page = '<section id="page" class="workspace-route-pane"></section>';

describe("viewerPane", () => {
  it("opens beside the pinned chat: over the app page, or the next chat", () => {
    assert.equal(covered(`<section id="pin" class="workspace-chat-pane" data-lead-pane>${card}</section>${page}`, "pin"), "page");
    assert.equal(covered(chat("a", true) + chat("b"), "a"), "b");
    assert.equal(covered(chat("a", true) + chat("b") + chat("c"), "a"), "b");
  });

  it("handles several chats inside the chat side of a page", () => {
    const side = (inner: string) => `<section class="workspace-chat-pane" data-lead-pane>${inner}</section>${page}`;
    assert.equal(covered(side(chat("a", true) + chat("b")), "a"), "b");
    assert.equal(covered(side(chat("a", true) + chat("b")), "b"), "b");
    assert.equal(covered(side(chat("a", true)), "a"), "page");
  });

  it("keeps every other chat's item in its own pane, never over the pinned chat", () => {
    assert.equal(covered(chat("a", true) + chat("b") + chat("c"), "b"), "b");
    assert.equal(covered(chat("a", true) + chat("b") + chat("c"), "c"), "c");
    assert.equal(covered(chat("a") + chat("b"), "a"), "a");
  });

  it("uses the window with a single chat", () => {
    assert.equal(covered(`<main id="one">${card}</main>`, "one"), null);
  });
});
