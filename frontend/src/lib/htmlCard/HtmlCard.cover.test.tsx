/** TASK-3047: the full-screen HTML card counts as a covering overlay, so the call follower card shows. */
import { win } from "../../app/chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { HtmlCard } from "./HtmlCard";
import { openModalOverlays } from "@/lib/ui/overlayStack";

test("full screen registers a covering overlay; Escape and unmount release it", async () => {
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => { root.render(<HtmlCard source="<p>hi</p>" title="Card" presentation="inline" readiness="ready" />); });
  const fullBtn = () => [...win.document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Full screen"));
  assert.equal(openModalOverlays(), 0);

  await act(async () => { (fullBtn() as unknown as HTMLElement).click(); });
  assert.equal(openModalOverlays(), 1, "open full-screen card covers the composer");
  await act(async () => {
    win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  });
  assert.equal(openModalOverlays(), 0, "Escape closes it and releases the cover");

  await act(async () => { (fullBtn() as unknown as HTMLElement).click(); });
  assert.equal(openModalOverlays(), 1);
  await act(async () => { root.unmount(); });
  assert.equal(openModalOverlays(), 0, "unmounting releases the cover");
});
