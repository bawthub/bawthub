/** TASK-3047: the call menu's Voice picker opens in the menu's own document (the Document PiP window). */
import { win } from "../../app/chat/RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { PopupShell } from "./PopupShell";

test("PopupShell with ownerDocument renders in that window and leaves the page unlocked", async () => {
  const pip = new Window({ url: "https://example.test/pip" });
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => {
    root.render(<PopupShell label="Voice" onClose={() => {}} ownerDocument={pip.document as unknown as Document}><button type="button">pick</button></PopupShell>);
  });
  assert.ok(pip.document.querySelector('[role="dialog"][aria-label="Voice"]'), "picker is in the pop-out window");
  assert.ok(win.document.querySelector('[role="dialog"][aria-label="Voice"]') === null, "not in the opener page");
  assert.notEqual(win.document.body.style.overflow, "hidden", "page scroll is not locked for a pop-out popup");
  await act(async () => { root.unmount(); });
  await pip.happyDOM.close();
});

test("CallMenu opens the Voice picker in the menu's document", () => {
  const src = readFileSync(new URL("../../app/chat/CallMenu.tsx", import.meta.url), "utf8");
  assert.match(src, /<ChatVoiceSection[^\n]*ownerDocument=\{anchor\.ownerDocument\}/);
  const voice = readFileSync(new URL("../../app/chat/voice/ChatVoiceSection.tsx", import.meta.url), "utf8");
  assert.match(voice, /<PopupShell[\s\S]*?ownerDocument=\{ownerDocument\}/);
});
