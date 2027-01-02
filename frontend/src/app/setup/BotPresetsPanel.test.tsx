import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotPresetsPanel, presetRowNote } from "./BotPresetsPanel";
import type { BotPresetsState } from "./api";
import { automaticLabel, TeamPanel } from "./TeamPanel";
import { LOCKED_COORDINATOR_NOTE, ONLY_COORDINATOR_NOTE } from "./teamPlan";

const state: BotPresetsState = {
  packs: [{
    pack: "stock", title: "Starter lineup", description: "One clear job each.", builtin: true,
    presets: [
      { ref: "stock/helper", slug: "helper", name: "Helper", role: "Everyday assistant", summary: "Answers questions.",
        icon: "✨", color: "sky", pick_if: "You want one bot.", differs: "Broadest scope.", recommended: true,
        provider_preference: ["anthropic"] },
      { ref: "stock/critic", slug: "critic", name: "Critic", role: "Review", summary: "Reviews changes.",
        icon: "", color: null, pick_if: "", differs: "", recommended: false, provider_preference: [] },
    ],
  }],
  selection: ["stock/critic"],
  stored: true,
  coordinator_required: false,
  plan: [{ ref: "stock/critic", slug: "critic", name: "Critic", action: "skip",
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
  assert.ok(html.includes("Critic"));
  assert.ok(!html.includes("already exists; it is left unchanged"));
  assert.ok(!html.includes('role="status"'));
});

test("a checked preset shows why it won't be created", () => {
  const html = render(["stock/critic"]);
  assert.ok(html.includes("already exists; it is left unchanged"));
  assert.equal(presetRowNote({ ...state.plan[0], action: "create", note: "Prefers openai; will use xai." }),
    "Prefers openai; will use xai.");
  assert.equal(presetRowNote(undefined), null);
});

test("a planned bot's model is shown once, by its library name (TASK-3851)", () => {
  const row = { ...state.plan[0], ref: "stock/helper", action: "create" as const, reason: undefined, endpoint: "vendor/raw-id", endpoint_id: 7 };
  const html = renderToStaticMarkup(createElement(BotPresetsPanel, {
    state: { ...state, plan: [row] }, selection: ["stock/helper"], onToggle: () => undefined, models: [{ id: 7, label: "Nice Name", vendor: "openai" }],
  }));
  assert.equal(presetRowNote(row), null);
  assert.equal(html.split("Nice Name").length, 2);
  assert.ok(!html.includes("raw-id"));
});

test("a bot with no chat model asks for a model, not a provider that may already be connected", () => {
  const reason = "No model in your library can run this agent yet. Connect a provider (any provider), then add one of its models in Setup.";
  assert.equal(presetRowNote({ ref: "stock/a", slug: "a", name: "A", action: "blocked", code: "no_chat_model", reason }),
    "Add a chat model.");
});

test("a saved choice that is no longer offered asks the owner to change it", () => {
  const reason = "'planner' is no longer offered. Change your selection to continue.";
  const html = renderToStaticMarkup(createElement(BotPresetsPanel, {
    state: { ...state, plan: [...state.plan, { ref: "starter/planner", slug: "planner", name: "planner", action: "blocked", reason }] },
    selection: ["stock/critic"], onToggle: () => undefined,
  }));
  assert.ok(html.includes("&#x27;planner&#x27; is no longer offered. Change your selection to continue."));
});

test("a checked preset gets inline name and icon fields showing the custom choice (TASK-2971)", () => {
  const html = renderToStaticMarkup(createElement(BotPresetsPanel, {
    state, selection: ["stock/helper"], onToggle: () => undefined,
    identities: { "stock/helper": { name: "Sunny", avatar: "🌞" } }, onIdentityChange: () => undefined,
  }));
  assert.match(html, /id="preset-name-stock-helper"[^>]*value="Sunny"|value="Sunny"[^>]*id="preset-name-stock-helper"/);
  assert.match(html, /Change Sunny&#x27;s icon/);
  assert.equal((html.match(/🌞/g) ?? []).length, 2);
  assert.doesNotMatch(html, /preset-name-stock-critic/);
});

test("the unset model option names its model and where it came from, or asks for one (TASK-3524, TASK-4380)", () => {
  const models = [{ id: 1, label: "GPT Sol", vendor: "openai" }, { id: 2, label: "Haiku", vendor: "openrouter" }];
  const row = { ref: "stock/a", slug: "a", name: "A" };
  assert.equal(automaticLabel({ ...row, action: "create", endpoint_id: 1 }, models, 1), "From step 1: GPT Sol");
  assert.equal(automaticLabel({ ...row, action: "create", endpoint_id: 1 }, models, null), "Picked for you: GPT Sol");
  assert.equal(automaticLabel({ ...row, action: "blocked", code: "no_chat_model" }, models), "Choose a model");
  assert.equal(automaticLabel({ ...row, action: "skip", reason: "exists" }, models, 1), "Automatic");
  // The plan names the user's own choice once there is one, never this option's model.
  assert.equal(automaticLabel({ ...row, action: "create", endpoint_id: 2 }, models, 1, true), "From step 1: GPT Sol");
  assert.equal(automaticLabel({ ...row, action: "create", endpoint_id: 2 }, models, null, true), "Automatic");
});

test("the team says once why OpenRouter lists other companies' models (TASK-4380)", () => {
  const packs = [{ ...state.packs[0], presets: state.packs[0].presets.map((preset) => ({ ...preset, tags: ["coordinator"], coordinates: true })) }];
  const notes = (vendor: string, other = vendor) => (renderToStaticMarkup(createElement(TeamPanel, {
    state: { ...state, packs }, purpose: "everyday", size: "full", onSize: () => undefined,
    selection: packs[0].presets.map((preset) => preset.ref), onToggle: () => undefined, identities: {}, onIdentityChange: () => undefined,
    models: [{ id: 1, label: "DeepSeek", vendor }, { id: 2, label: "Claude Haiku", vendor: other }], endpoints: {}, onEndpoint: () => undefined,
  })).match(/Your OpenRouter key gives you access to models from several companies\./g) ?? []).length;
  assert.equal(notes("openrouter"), 1);
  assert.equal(notes("ollama", "openrouter"), 1, "a mixed list says it once, about OpenRouter only");
  assert.equal(notes("anthropic"), 0);
});

test("a new install's only checked coordinator can't be unchecked and says why (TASK-4069)", () => {
  const [helper, critic] = state.packs[0].presets;
  const packs = [{ ...state.packs[0], presets: [
    { ...helper, tags: ["coordinator"], coordinates: true },
    { ...critic, tags: ["coordinator"], coordinates: true },
  ] }];
  const locked = (selection: string[], coordinator_required = true) => {
    const html = renderToStaticMarkup(createElement(BotPresetsPanel, {
      state: { ...state, packs, coordinator_required }, selection, onToggle: () => undefined }));
    return [(html.match(/<input[^>]*type="checkbox"[^>]*disabled=""/g) ?? []).length, html.includes(LOCKED_COORDINATOR_NOTE)];
  };
  assert.deepEqual(locked(["stock/helper"]), [1, true]);
  assert.deepEqual(locked(["stock/helper", "stock/critic"]), [0, false]);
  assert.deepEqual(locked(["stock/helper"], false), [0, false]);
});

test("a team offers a second coordinator only where it is already chosen (TASK-4077)", () => {
  const [helper, critic] = state.packs[0].presets;
  const packs = [{ ...state.packs[0], presets: [
    { ...helper, tags: ["coordinator"], coordinates: true },
    { ...critic, tags: ["coordinator"], coordinates: true },
  ] }];
  const team = (selection: string[], purpose: "everyday" | "solo" = "everyday") => renderToStaticMarkup(createElement(TeamPanel, {
    state: { ...state, packs, coordinator_required: true }, purpose, size: "full", onSize: () => undefined,
    selection, onToggle: () => undefined, identities: {}, onIdentityChange: () => undefined, models: [], endpoints: {}, onEndpoint: () => undefined,
  }));
  const alone = team(["stock/helper"]);
  assert.ok(!alone.includes("Critic") && !alone.includes("More you can add"));
  assert.ok(alone.includes(ONLY_COORDINATOR_NOTE) && !alone.includes(LOCKED_COORDINATOR_NOTE), "it names no other coordinator to check");
  assert.ok(team(["stock/critic"]).includes(LOCKED_COORDINATOR_NOTE), "both are on screen, so it can be swapped");
  const solo = team(["stock/helper"], "solo");
  assert.ok(solo.includes("Helper"));
  assert.doesNotMatch(solo, /coordinator|always included/i, "one bot alone needs no team role (TASK-4498)");
});
