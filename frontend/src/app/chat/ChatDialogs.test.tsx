// TASK-4325: the server keeps a bot's instructions from anyone who isn't an admin. Their chat menu
// opens a note saying so, never an empty editor.
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";

let admin = false;
mock.module("@/lib/useIsAdmin", { namedExports: { useIsAdmin: () => admin, ADMIN_ONLY_INSTRUCTIONS: "Only an admin can see this." } });
mock.module("./ImageLightbox", { defaultExport: () => null });
mock.module("@/app/tasks/link/LinkToTaskModal", { defaultExport: () => null });
mock.module("./QuickSystemPromptEditor", { defaultExport: () => <textarea data-editor="prompt" /> });
mock.module("./PersonaSwitcher", { defaultExport: () => <textarea data-editor="persona" /> });

let ChatDialogs: typeof import("./ChatDialogs").default;
before(async () => { ({ default: ChatDialogs } = await import("./ChatDialogs")); });

const noop = () => {};
for (const [which, title] of [["prompt", "System message"], ["persona", "Persona"]] as const) {
  const open = (onClose: () => void) => mountTest(<ChatDialogs
    lightbox={null} closeLightbox={noop} linkTurnParams={null} closeLinkTurn={noop}
    systemPromptEditorOpen={which === "prompt"} setSystemPromptEditorOpen={onClose}
    personaSwitcherOpen={which === "persona"} setPersonaSwitcherOpen={onClose}
    selectedBot="fern" botName="Fern" isAgentBot={false} onBotsChanged={noop} onPersonaSwitched={noop} />);

  test(`${title}: someone who isn't an admin reads why, with nothing to edit, and can close it`, async () => {
    admin = false;
    let closed = 0;
    await open(() => { closed += 1; });
    const dialog = document.querySelector('[role="dialog"]')!;
    assert.match(dialog.textContent!, new RegExp(`${title} · Fern.*Only an admin can see this\\.`));
    assert.equal(document.querySelectorAll("textarea, input").length, 0);
    await act(async () => [...dialog.querySelectorAll("button")].find((el) => el.textContent === "Close")!.click());
    assert.equal(closed, 1);
  });

  test(`${title}: an admin gets the editor`, async () => {
    admin = true;
    await open(noop);
    assert.ok(document.querySelector(`[data-editor="${which}"]`));
  });
}
