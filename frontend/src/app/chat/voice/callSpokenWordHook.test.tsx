import { Window } from "happy-dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { useVoiceCallControls } from "../../voiceCallControls";
import { SPOKEN_HOLD_MS, useCallSpokenWordHighlight } from "./callSpokenWord";

test("on a call, a word that went dark stays dark until a new word is found", async (t) => {
  const win = new Window();
  const lights = new Map<string, Range[]>();
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true, window: win, document: win.document, NodeFilter: win.NodeFilter, Element: win.Element, Text: win.Text,
    CSS: { highlights: lights },
    Highlight: class { constructor(...ranges: Range[]) { return ranges; } },
  });
  const { createRoot } = await import("react-dom/client");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = { current: document.createElement("div") };
  scope.current.innerHTML = `<div data-assistant-bubble><div class="markdown-body"><p>Running it now.</p></div></div>`;
  document.body.append(scope.current);
  const host = document.createElement("div");
  const root = createRoot(host);
  function Call({ spoken }: { spoken: string }) {
    useCallSpokenWordHighlight(scope, spoken, true);
    return null;
  }
  const say = (spoken: string) => act(async () => root.render(<Call spoken={spoken} />));
  const lit = () => [...lights.values()].flat().map(String).join();

  useVoiceCallControls.setState({ botSpeaking: true });
  await say("Running it now.");
  assert.equal(lit(), "now.");
  useVoiceCallControls.setState({ botSpeaking: false });
  t.mock.timers.tick(SPOKEN_HOLD_MS);
  assert.equal(lit(), "");

  // The next line is heard before it is on the page.
  useVoiceCallControls.setState({ botSpeaking: true });
  await say("Running it now. The");
  assert.equal(lit(), "");
  scope.current.querySelector(".markdown-body")!.insertAdjacentHTML("beforeend", "<p>The pause finished.</p>");
  await say("Running it now. The pause");
  assert.equal(lit(), "pause");

  await act(async () => root.unmount());
  useVoiceCallControls.setState({ botSpeaking: false });
  await win.happyDOM.abort();
});
