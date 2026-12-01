// Synthetic geometry fixture. Real AppLayoutClient viewport effect and focus
// shortcut; unrelated shell furniture is replaced by the owned runner. The
// normal-flow bottom stack below models chat layout, NOT native iOS keyboard UI.
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import Layout from "../(app)/AppLayoutClient";
import { focusComposerShortcut } from "./focusComposerShortcut";

export function mountComposerFocusFixture() {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(<Layout>
    <div data-fixture-pane style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, overflow: "hidden" }}>
      <div data-fixture-transcript style={{ flex: 1, minHeight: 0, overflow: "auto" }}><div style={{ height: 1500 }}>Synthetic transcript — no message source</div></div>
      <div data-chat-bottom-stack style={{ flexShrink: 0, padding: 8 }}>
        <textarea data-chat-composer defaultValue="fixture draft stays unchanged" aria-label="Fixture message" style={{ display: "block", width: "100%", height: 60, boxSizing: "border-box", fontSize: 16 }} />
      </div>
    </div>
  </Layout>));
  const onKey = (event: KeyboardEvent) => focusComposerShortcut(event);
  window.addEventListener("keydown", onKey);
  return { cleanup() { window.removeEventListener("keydown", onKey); flushSync(() => root.unmount()); host.remove(); } };
}
