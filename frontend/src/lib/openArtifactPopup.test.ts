import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Window } from "happy-dom";
import { onArtifactPopupRequest, openArtifactPopup, paneBesidePinned } from "@/lib/openArtifactPopup";

const ID = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";

/** Where an item opened from the card in `from` goes: a pane's id, or the window. */
function covered(html: string, from: string): string {
  const { document } = new Window();
  document.body.innerHTML = html;
  const card = document.querySelector(`#${from} .card`) as unknown as Element;
  let beside = false;
  const stop = onArtifactPopupRequest((request) => { beside = request.beside; });
  try { assert.equal(openArtifactPopup(ID, card), true); } finally { stop(); }
  return beside ? paneBesidePinned(document as unknown as Document)?.id ?? "window" : "window";
}
const card = '<p class="card"></p>';
const chat = (id: string, lead = false) => `<div id="${id}" data-chat-pane="${id}" ${lead ? "data-lead-pane" : ""}>${card}</div>`;
const page = `<section id="page" class="workspace-route-pane">${card}</section>`;

describe("openArtifactPopup", () => {
  it("opens beside the pinned chat: over the app page, or the next chat", () => {
    assert.equal(covered(`<section id="pin" class="workspace-chat-pane" data-lead-pane>${card}</section>${page}`, "pin"), "page");
    assert.equal(covered(chat("a", true) + chat("b") + chat("c"), "a"), "b");
  });

  it("handles several chats inside the chat side of a page", () => {
    const side = (inner: string) => `<section class="workspace-chat-pane" data-lead-pane>${inner}</section>${page}`;
    assert.equal(covered(side(chat("a", true) + chat("b")), "a"), "b");
    assert.equal(covered(side(chat("a", true)), "a"), "page");
    assert.equal(covered(side(chat("a", true) + chat("b")), "b"), "window");
  });

  it("covers the whole app from everywhere else", () => {
    assert.equal(covered(`<section class="workspace-chat-pane" data-lead-pane></section>${page}`, "page"), "window");
    assert.equal(covered(chat("a", true) + chat("b"), "b"), "window");
    assert.equal(covered(`<main id="one">${card}</main>`, "one"), "window");
  });

  it("says when no host can show it, so a link still navigates", () => {
    assert.equal(openArtifactPopup(ID), false);
  });
});
