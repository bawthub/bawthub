import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import ComposerTurnLine, { useComposerTurnFailed } from "./ComposerTurnLine";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});


function Probe({ botId, active }: { botId: string; active: boolean }) {
  return useComposerTurnFailed(botId, active) ? <ComposerTurnLine tone="error" /> : null;
}

const complete = (botId: string, status: string) => act(async () => {
  window.dispatchEvent(new CustomEvent("app:turn-complete", { detail: { bot_id: botId, status } }));
});
const line = () => document.querySelector("[data-composer-turn-line]")?.getAttribute("data-composer-turn-line") ?? null;

test("the lit top edge turns red after a failed turn and clears when the next turn starts", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const render = (botId: string, active: boolean) => act(async () => root.render(<Probe botId={botId} active={active} />));

  await render("fixture", true);
  await complete("fixture", "completed");
  await render("fixture", false);
  assert.equal(line(), null, "a completed turn leaves no line");

  await render("fixture", true);
  await complete("other-bot", "error");
  await render("fixture", false);
  assert.equal(line(), null, "another bot's failure is not this composer's");

  await render("fixture", true);
  await complete("fixture", "cancelled");
  await render("fixture", false);
  assert.equal(line(), null, "a user stop is not a failure");

  await render("fixture", true);
  await complete("fixture", "timeout");
  await render("fixture", false);
  assert.equal(line(), "error", "a timed-out turn holds the red line");

  await render("fixture", true);
  assert.equal(line(), null, "the next turn clears it");
  await render("fixture", false);
  assert.equal(line(), null, "and it stays cleared after a clean finish");

  await act(async () => root.unmount());
  host.remove();
});
