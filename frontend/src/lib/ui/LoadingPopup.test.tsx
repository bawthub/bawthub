import { win } from "../../app/chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { LoadingPopup } from "./LoadingPopup";
import { PopupShell } from "./PopupShell";

test("a loading popup shows a line, and focus still returns to the trigger after the real popup replaces it", async () => {
  const doc = win.document as unknown as Document;
  const trigger = doc.createElement("button");
  const host = doc.createElement("div");
  doc.body.append(trigger, host);
  const root = createRoot(host);
  trigger.focus();
  await act(async () => root.render(<LoadingPopup key="loading" label="feedback" onClose={() => {}} />));
  assert.match(doc.querySelector("[role=status]")?.textContent ?? "", /Loading feedback…/);
  assert.ok(doc.querySelector("[role=dialog]")!.contains(doc.activeElement), "the popup holds the keyboard");
  await act(async () => root.render(<PopupShell key="real" label="Feedback" onClose={() => {}}><input /></PopupShell>));
  assert.ok(doc.querySelector('[role=dialog][aria-label="Feedback"]')!.contains(doc.activeElement));
  await act(async () => root.render(null));
  assert.ok(doc.activeElement === trigger, "closing returns to what opened it");
  await act(async () => root.unmount());
});
