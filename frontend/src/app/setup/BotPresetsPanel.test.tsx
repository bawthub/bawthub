import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotPresetsPanel, presetRowNote } from "./BotPresetsPanel";
import type { BotPresetsState } from "./api";

const state: BotPresetsState = {
  packs: [{
    pack: "starter", title: "Starter lineup", description: "One clear job each.", builtin: true,
    presets: [
      { ref: "starter/helper", slug: "helper", name: "Helper", role: "Everyday assistant", summary: "Answers questions.",
        icon: "✨", color: "sky", pick_if: "You want one bot.", differs: "Broadest scope.", recommended: true,
        provider_preference: ["anthropic"] },
      { ref: "starter/critic", slug: "critic", name: "Critic", role: "Review", summary: "Reviews changes.",
        icon: "", color: null, pick_if: "", differs: "", recommended: false, legacy: true, provider_preference: [] },
    ],
  }],
  selection: ["starter/critic"],
  stored: true,
  plan: [{ ref: "starter/critic", slug: "critic", name: "Critic", action: "skip",
    reason: "A bot named 'critic' already exists; it is left unchanged." }],
};

function render(selection: string[]) {
  return renderToStaticMarkup(createElement(BotPresetsPanel, { state, selection, onToggle: () => undefined }));
}

test("shows role, recommendation and differences for each preset", () => {
  const html = render([]);
  assert.ok(html.includes("Everyday assistant"));
  assert.ok(html.includes("Recommended"));
  assert.ok(html.includes("How it differs: Broadest scope."));
  assert.ok(!html.includes("Critic"));
  assert.ok(!html.includes("already exists; it is left unchanged"));
});

test("a checked preset shows why it won't be created", () => {
  const html = render(["starter/critic"]);
  assert.ok(html.includes("already exists; it is left unchanged"));
  assert.equal(presetRowNote({ ...state.plan[0], action: "create", note: "Prefers openai; will use xai." }),
    "Prefers openai; will use xai.");
  assert.equal(presetRowNote(undefined), null);
});
