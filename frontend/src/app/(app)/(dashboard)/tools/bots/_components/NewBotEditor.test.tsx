import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ModelEndpoint } from "@/app/tools/api";
import { NEW_BOT_SLUG_RULE } from "@/lib/botSlug";
import { modelEndpointsQueryKey } from "@/app/models/useModelEndpoints";
import { blankBotDraft } from "../_lib/createDraft";
import { NewBotEditor } from "./NewBotEditor";

function render(options: { blank?: boolean; typedSlug?: string | null; valid?: boolean; creating?: boolean; error?: string } = {}) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  query.setQueryData(modelEndpointsQueryKey({ kind: "chat" }), [
    { id: 17, model_key: "catalog-model", harness: "chat", eligibility: { eligible: true } } as ModelEndpoint,
  ]);
  const draft = options.blank ? blankBotDraft() : { ...blankBotDraft(), name: "Draft", system_prompt: options.valid ? "Deliberate prompt" : "", endpoint_id: 17, default_model: "catalog-model" };
  try {
    return renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(QueryClientProvider, { client: query }, createElement(NewBotEditor, {
    typedSlug: options.typedSlug !== undefined ? options.typedSlug : options.blank ? null : "new-bot", setTypedSlug: () => {}, draft, setDraft: () => {}, onClose: () => {}, onDiscard: () => {},
    colorMap: {}, botColorOptions: [], voices: [], routeEndpoints: [], onVisibleEndpointsChange: () => {}, subagentModels: [],
    globalPromptCacheTtl: null, settingApplies: () => true,
    onCreate: () => {}, creating: options.creating ?? false, createError: options.error ?? null,
    }))));
  } finally {
    query.clear();
  }
}

test("TASK-1889: missing prompt disables Create independently from backend availability", () => {
  const html = render();
  assert.match(html, /<button[^>]*disabled=""[^>]*>Create bot<\/button>/);
  assert.match(html, /Enter a system prompt/);
  assert.doesNotMatch(html, /server cannot yet/);
});

test("TASK-1889: complete valid draft enables Create and untouched continuity inherits", () => {
  const html = render({ valid: true });
  const create = html.match(/<button[^>]*>Create bot<\/button>/)?.[0] ?? "";
  assert.match(create, /aria-describedby=/);
  assert.doesNotMatch(create, / disabled=""/);
  assert.match(html, /Inherits the server&#x27;s session continuity/);
});

test("TASK-1889: pending creation locks draft and dismissal with accessible busy feedback", () => {
  const html = render({ valid: true, creating: true });
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /<fieldset[^>]*disabled=""/);
  assert.match(html, /Creating…/);
  assert.match(html, /Keep this page open/);
});

test("TASK-1889: rejected draft remains rendered with an accessible error", () => {
  const html = render({ valid: true, error: "Duplicate slug. Your draft is kept." });
  assert.match(html, /role="alert".*>Duplicate slug. Your draft is kept./);
  assert.match(html, /value="new-bot"/);
  assert.match(html, /Deliberate prompt/);
});

test("TASK-3849: a fresh draft marks every required field and says what is still needed", () => {
  const html = render({ blank: true });
  assert.match(html, /Still needed: name, model\./);
  for (const label of ["Name", "Bot ID", "Model", "System Prompt"]) {
    assert.match(html, new RegExp(`${label}\\s*<span aria-hidden="true">\\s*\\*</span>`));
  }
  assert.match(html, /Enter a name\./);
  assert.match(html, /Filled in from the name/);
  assert.ok(!html.includes(NEW_BOT_SLUG_RULE));
  assert.match(html, /You are a friendly, helpful assistant/);
});

test("TASK-3849: the form says where the bot ID comes from", () => {
  const following = render({ valid: true, typedSlug: null });
  assert.match(following, /value="draft"/);
  assert.match(following, /Filled in from the name/);
  const typed = render({ valid: true, typedSlug: "garden" });
  assert.match(typed, /value="garden"/);
  assert.doesNotMatch(typed, /Filled in from the name/);
  for (const html of [following, typed]) assert.match(html, /Up to 42 characters/);
  assert.ok(render({ valid: true, typedSlug: "g".repeat(43) }).includes(NEW_BOT_SLUG_RULE));
});
