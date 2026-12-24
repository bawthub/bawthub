/** TASK-3933: a form body must never pick up the paragraph reading cap, which squeezed every field on desktop. */
import { win } from "../../app/chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { EditorDialog, type EditorDialogSize } from "./EditorDialog";

async function panelFor(size: EditorDialogSize) {
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => {
    root.render(<EditorDialog label="Edit" size={size} onClose={() => {}} header="Edit"><textarea /></EditorDialog>);
  });
  const panel = win.document.querySelector("[data-popup-panel]");
  assert.ok(panel, `${size} dialog rendered`);
  const result = { className: panel.className, capped: !!panel.querySelector("textarea")?.closest("[data-popup-prose]") };
  await act(async () => { root.unmount(); });
  host.remove();
  return result;
}

test("no dialog size applies the paragraph width cap to its fields", async () => {
  for (const size of ["editor", "form", "compact"] as const) {
    assert.equal((await panelFor(size)).capped, false, size);
  }
});

test("a form has a definite desktop width; a compact dialog sizes to its content", async () => {
  assert.match((await panelFor("form")).className, /(^| )sm:w-\[42rem\]( |$)/);
  assert.doesNotMatch((await panelFor("compact")).className, /sm:w-/);
});

test("Edit tag uses the wide editor for its long instructions", () => {
  const source = readFileSync(new URL("../../app/(app)/(dashboard)/tools/bot-tags/_components/TagEditDialog.tsx", import.meta.url), "utf8");
  assert.match(source, /<EditorDialog [^\n]*size="editor"/);
});
