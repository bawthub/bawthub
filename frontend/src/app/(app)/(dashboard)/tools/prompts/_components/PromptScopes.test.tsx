import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { Window } from "happy-dom";
import { BotPromptOverridesSection } from "../../bots/_components/BotPromptOverridesSection";
import ScopedPromptEditor from "./ScopedPromptEditor";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  localStorage: { configurable: true, value: window.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const row = {
  key: "history.summarization.single", title: "Session summary", scope_type: "bot", scope_id: "example-bot",
  source: "db_override", body_length: 20, updated_at: "2026-11-08T00:00:00Z", updated_by: "operator",
};
const full = { ...row, body: "Bot-specific {messages}", required_vars: ["messages"], placeholders: ["messages"], metadata: {} };

async function mount(child: React.ReactNode, rows = [row]) {
  const requests: URL[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    requests.push(url);
    if (url.pathname.endsWith("/index") || url.pathname.endsWith("/overrides")) return Response.json({ prompts: rows, total_count: rows.length });
    if (url.pathname.endsWith("/versions")) return Response.json({ versions: [{ version: 1, body: full.body }], total_count: 1 });
    const global = url.searchParams.get("scope_type") === "global";
    return Response.json(global ? { ...full, body: "Global {messages}", scope_type: "global", scope_id: "*" } : full);
  };
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<MemoryRouter>{child}</MemoryRouter>));
  return { requests, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}

test("bot editor shows only actual overrides with author and opens the shared scoped editor", async () => {
  const app = await mount(<BotPromptOverridesSection slug="example-bot" />, [
    row, { ...row, key: "inherited", scope_type: "global", scope_id: "*" },
  ]);
  try {
    const section = document.querySelector<HTMLElement>('section[aria-label="Prompt overrides"]');
    assert.ok(section);
    assert.equal(section.querySelectorAll("li").length, 1);
    assert.equal(section.querySelector("code")?.textContent, row.key);
    const byline = section.querySelector("li button span:last-child");
    assert.match(byline?.textContent ?? "", /by operator$/);
    const request = app.requests.find((url) => url.pathname.endsWith("/index"));
    assert.ok(request);
    assert.equal(request.searchParams.get("scope_type"), "bot");
    assert.equal(request.searchParams.get("scope_id"), "example-bot");
    assert.equal(request.searchParams.get("include_defaults"), "false");
    const open = section.querySelector<HTMLButtonElement>("li button");
    assert.ok(open);
    await act(async () => open.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.querySelector("summary")?.textContent?.trim(), "Diff against global prompt");
    assert.ok(app.requests.some((url) => url.searchParams.get("scope_type") === "bot" && url.searchParams.get("scope_id") === "example-bot"));
  } finally { await app.unmount(); }
});

test("bot editor gives an explicit inherited empty state", async () => {
  const app = await mount(<BotPromptOverridesSection slug="example-bot" />, []);
  try {
    const section = document.querySelector<HTMLElement>('section[aria-label="Prompt overrides"]');
    assert.ok(section);
    assert.equal(section.querySelectorAll("li").length, 0);
    assert.equal(section.querySelector("p:last-child")?.textContent, "No prompt overrides. This bot inherits global registry prompts.");
  } finally { await app.unmount(); }
});

test("global prompt editor links to the bots that override that key", async () => {
  const app = await mount(<ScopedPromptEditor promptKey={row.key} scopeType="global" onClose={() => {}} />);
  try {
    const link = document.querySelector<HTMLAnchorElement>('a[href="/bots?bot=example-bot&tab=prompt"]');
    assert.ok(link);
    assert.equal(link.textContent, "example-bot");
    assert.equal(app.requests.filter((url) => url.pathname.endsWith(`/${row.key}/overrides`)).length, 1);
  } finally { await app.unmount(); }
});
