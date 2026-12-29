import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { toolsApi } from "@/app/tools/api";
import { providersApi } from "@/app/providers/useProviders";
import { sizeLabel } from "./ollamaContext";

const window = new Window({ url: "http://localhost/tools/settings/models" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
const path = (key: string, auth: string) => ({ id: key.length, key, vendor: "anthropic", protocol: "anthropic-messages" as const, base_url: null,
  auth_mechanism: auth, engine_kind: null, billing_mode: auth === "oauth" ? "subscription" as const : "metered" as const, system_prompt_overrides: {} });

const LISTED = [
  { id: "claude-sample-5-1", name: "Claude Sample 5.1", description: "", context_length: 1_000_000 },
  { id: "claude-sample-5", name: "Claude Sample 5", description: "The one before.", context_length: 200_000 },
  { id: "claude-mystery", name: "Claude Mystery", description: "" },
  { id: "claude-shared", name: "Claude Shared", description: "" },
  { id: "claude-tuned", name: "Claude Tuned", description: "Theirs", context_length: 200_000 },
];

/** In the library from another account, with every shared value set by hand. */
const TUNED = { key: "claude-tuned", display_name: "My tuned model", description: "Mine", default_context_window: 128_000, default_tool_support: "native" };

/** The window on one account, over a library that has the first model under another name and "claude-shared" on another account. */
async function openWindow(t: TestContext) {
  const saved: unknown[] = [];
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [path("sample-api", "api-key"), path("sample-oauth", "oauth")] }));
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [{ key: "claude-shared", display_name: "My shared model", description: "Mine", default_context_window: 400_000 }, TUNED] as never }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [
    { id: 1, access_path_key: "sample-oauth", upstream_model_id: "claude-sample-5-1", model_key: "my-sample" },
    { id: 2, access_path_key: "sample-api", upstream_model_id: "claude-shared", model_key: "claude-shared" },
  ] as never }));
  t.mock.method(providersApi, "list", async () => []);
  t.mock.method(toolsApi, "putCatalogModel", async (alias: string, body: { display_name: string; default_context_window: number }) => {
    bodies.push({ key: alias, ...body });
    saved.push([alias, body.display_name, body.default_context_window]);
    return {} as never;
  });
  t.mock.method(toolsApi, "putModelEndpoint", async () => ({}) as never);
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ models: LISTED }), { status: 200, headers: { "content-type": "application/json" } }));
  const { AddModelDialog } = await import("./AddModelDialog");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  await act(async () => root.render(<AddModelDialog open onClose={() => {}} suggestedProvider="anthropic" suggestedAccessKey="sample-oauth" />));
  await settle(); await settle(); await settle();
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const button = (text: string) => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).findLast(b => b.textContent!.startsWith(text))!;
  return {
    saved, bodies, dialog, button,
    rows: () => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button[aria-pressed]")),
    press: (text: string) => act(async () => button(text).click()),
    type: (selector: string, value: string) => act(async () => {
      const input = dialog().querySelector<HTMLInputElement>(selector)!;
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    }),
    close: async () => { await act(async () => root.unmount()); host.remove(); },
  };
}

test("rows show a name, what's known about the model, and Added under any name (TASK-4234)", async t => {
  const w = await openWindow(t);
  try {
    assert.deepEqual(w.rows().map(row => row.textContent), [
      "Claude Sample 5.1claude-sample-5-1 · 1M contextAdded",
      "Claude Sample 5The one before.claude-sample-5 · 200K context",
      "Claude Mysteryclaude-mystery",
      "Claude Sharedclaude-shared",
      "Claude TunedTheirsclaude-tuned · 200K context",
    ]);
    assert.equal(w.rows()[0]!.disabled, true);
    assert.doesNotMatch(w.dialog().textContent!, /Advanced details|Context/, "nothing is asked before a model is picked");
    for (const [query, count] of [["sample 5.1", 1], ["claude-mystery", 1], ["one before", 1], ["claude", 5]] as const) {
      await w.type('input[aria-label="Search models"]', query);
      assert.equal(w.rows().length, count, query);
    }
    await w.type('input[aria-label="Search models"]', "Claude Sample 5");
    assert.deepEqual(w.rows().map(row => row.querySelector("span span")!.textContent), ["Claude Sample 5", "Claude Sample 5.1"], "the exact name first (TASK-4639)");
  } finally { await w.close(); }
});

test("a size the provider reports isn't asked for, and the shown name is the saved one (TASK-4234)", async t => {
  const w = await openWindow(t);
  try {
    await w.press("Claude Sample 5The");
    assert.ok(w.dialog().querySelector('[role="radiogroup"][aria-label="Context size"]') === null);
    assert.match(w.dialog().textContent!, /Advanced details.*Name in BawtHub.*Context sizeReported by Anthropic\./);
    await w.press("Add model"); await settle();
    assert.deepEqual(w.saved, [["claude-sample-5", "Claude Sample 5", 200_000]]);
  } finally { await w.close(); }
});

test("an unknown size starts at 128K, and Other needs a number (TASK-4234)", async t => {
  const w = await openWindow(t);
  const picked = () => w.dialog().querySelector('[aria-label="Context size"] [aria-checked="true"]')!.textContent;
  try {
    await w.press("Claude Mystery");
    assert.match(w.dialog().textContent!, /4 · Context size.*Anthropic doesn't say for this model\./);
    assert.equal(picked(), "128K");
    assert.equal(w.button("Add model").disabled, false);
    await w.press("Other");
    assert.equal(w.button("Add model").disabled, true);
    await w.type('input[placeholder="e.g. 256000"]', "300000");
    await w.press("Add model"); await settle();
    assert.deepEqual(w.saved, [["claude-mystery", "Claude Mystery", 300_000]]);

    await w.press("Claude Shared");
    assert.ok(w.dialog().querySelector('[role="radiogroup"][aria-label="Context size"]') === null, "a size saved with the model before isn't asked for again");
    assert.match(w.dialog().textContent!, /Context sizeSaved when you added this model before\./);
    await w.press("Add model"); await settle();
    assert.deepEqual(w.saved[1], ["claude-shared", "My shared model", 400_000], "and its name");
  } finally { await w.close(); }
});

test("adding a library model on another account leaves its shared entry as it was (TASK-4234)", async t => {
  const w = await openWindow(t);
  try {
    await w.press("Claude Tuned");
    assert.match(w.dialog().textContent!, /Context sizeSaved when you added this model before\./);
    await w.press("Add model"); await settle();
    assert.deepEqual(w.bodies, [{ ...TUNED, vendor: "anthropic" }]);
  } finally { await w.close(); }
});

test("sizes read the way providers and local servers count them", () => {
  assert.deepEqual([128_000, 200_000, 272_000, 1_000_000, 1_050_000, 32_768, 131_072, 262_144, 1_048_576, 4_194_304].map(sizeLabel),
    ["128K", "200K", "272K", "1M", "1.05M", "32K", "128K", "256K", "1M", "4M"]);
});

test("a save that fails says why beside the buttons, not down in the scrolled form (TASK-4234)", async t => {
  const w = await openWindow(t);
  try {
    t.mock.method(toolsApi, "putCatalogModel", async () => { throw new Error("Not allowed here"); });
    await w.press("Claude Sample 5The one before.");
    await w.press("Add model"); await settle();
    const alert = w.dialog().querySelector('[role="alert"]')!;
    assert.equal(alert.textContent, "Not allowed here");
    assert.ok(!alert.closest(".overflow-y-auto"), "the form's scroll area can hide it");
    assert.ok(alert.parentElement!.contains(w.button("Add model")));
  } finally { await w.close(); }
});
