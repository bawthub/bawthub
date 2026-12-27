import assert from "node:assert/strict";
import { afterEach, before, mock, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { PromptEditorScope } from "./usePromptEditor";
import type { PromptRecord } from "@/app/tools/api";

let agree = true;
mock.module("@/lib/ui/confirmAction", { namedExports: { confirmAction: async () => agree, mayDiscard: async (dirty: boolean) => !dirty || agree } });
let usePromptEditor: typeof import("./usePromptEditor").usePromptEditor;
before(async () => { ({ usePromptEditor } = await import("./usePromptEditor")); });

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

const prompt: PromptRecord = {
  key: "history.summarization.single", title: "Summary", body: "Summary {messages}",
  category: "history", format: "plain_text", scope_type: "bot", scope_id: "example-bot",
  source: "db_override", required_vars: ["messages"], placeholders: ["messages"], metadata: {},
};

async function mount(scope: PromptEditorScope, initial = prompt, classFailure = false) {
  const requests: { url: URL; init?: RequestInit }[] = [];
  let changed = 0;
  let closed = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), "http://localhost");
    requests.push({ url, init });
    let payload: unknown = initial;
    if (url.pathname.endsWith("/versions")) payload = { versions: [], total_count: 0 };
    else if (url.pathname.endsWith("/validate") || url.pathname.endsWith("/preview")) {
      payload = { valid: true, required_vars: [], placeholders: [], missing_required: [], unknown_placeholders: [], errors: [], rendered_preview: "rendered" };
    } else if (url.pathname.endsWith("/reset")) payload = { ...initial, body: "Global fallback {messages}", scope_type: "global", scope_id: "*" };
    else if (url.pathname.endsWith("/sync-class")) {
      if (classFailure) return Response.json({ error: "classification unavailable" }, { status: 503 });
      const { sync } = JSON.parse(String(init?.body));
      payload = { key: initial.key, sync: sync ?? "product", explicit: sync };
    } else if (init?.method === "PATCH") {
      const draft = JSON.parse(String(init.body));
      const metadata = { ...draft.metadata };
      delete metadata.sync;
      if (initial.metadata?.sync) metadata.sync = initial.metadata.sync;
      payload = { ...initial, ...draft, metadata, provenance: "tenant_override" };
    }
    return Response.json(payload);
  };
  let state!: ReturnType<typeof usePromptEditor>;
  function Harness() {
    state = usePromptEditor({ promptKey: prompt.key, ...scope, onChanged: () => { changed += 1; }, onClose: () => { closed += 1; } });
    return null;
  }
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Harness />));
  return {
    state: () => state, requests, changed: () => changed, closed: () => closed,
    unmount: async () => { await act(async () => root.unmount()); host.remove(); },
  };
}

test("bot controller scopes detail, history, preview, save and remove to the same bot", async () => {
  const app = await mount({ scopeType: "bot", scopeId: "example-bot" });
  try {
    assert.equal(app.state().selectedPrompt?.scope_id, "example-bot");
    await act(async () => { await app.state().previewDraft(); });
    await act(async () => { app.state().setEditor((draft) => draft && { ...draft, body: "New {messages}" }); });
    assert.equal(app.state().hasUnsavedChanges, true);
    await act(async () => { await app.state().saveDraft(); });
    assert.equal(app.state().hasUnsavedChanges, false);
    const save = app.requests.find((request) => request.init?.method === "PATCH");
    assert.ok(save);
    assert.deepEqual(
      { type: JSON.parse(String(save.init?.body)).scope_type, id: JSON.parse(String(save.init?.body)).scope_id },
      { type: "bot", id: "example-bot" },
    );
    await act(async () => { await app.state().resetOverride(); });
    assert.equal(app.state().selectedPrompt?.scope_type, "global");
    assert.equal(app.state().notice?.message, "Override removed. Using the global prompt.");
    for (const request of app.requests.filter((request) => request.init?.method !== "PATCH")) {
      assert.equal(request.url.searchParams.get("scope_type"), "bot", request.url.href);
      assert.equal(request.url.searchParams.get("scope_id"), "example-bot", request.url.href);
    }
    assert.equal(app.changed(), 2);
  } finally { await app.unmount(); }
});

test("a prompt someone else saved meanwhile is kept until the user saves again", async () => {
  const app = await mount({ scopeType: "bot", scopeId: "example-bot" });
  try {
    const answer = globalThis.fetch;
    const sent: Array<{ body: string; expected_body?: string }> = [];
    globalThis.fetch = async (input, init) => {
      if (init?.method === "PATCH") {
        sent.push(JSON.parse(String(init.body)));
        if (sent.length === 1) return Response.json({ detail: { code: "prompt_changed", message: "Changed", current_body: "Theirs {messages}", updated_by: "byte" } }, { status: 409 });
      }
      return answer(input, init);
    };
    await act(async () => { app.state().setEditor((draft) => draft && { ...draft, body: "Mine {messages}" }); });
    await act(async () => { await app.state().saveDraft(); });
    assert.match(app.state().notice?.message ?? "", /^byte saved a newer version, so yours wasn't saved/);
    assert.equal(app.state().editor?.body, "Mine {messages}");
    assert.equal(app.state().hasUnsavedChanges, true);
    await act(async () => { await app.state().saveDraft(); });
    assert.deepEqual(sent.map((save) => save.expected_body), ["Summary {messages}", "Theirs {messages}"]);
    assert.equal(app.state().hasUnsavedChanges, false);
  } finally { await app.unmount(); }
});

test("removing an override after global fallback is loaded cannot reset the global row", async () => {
  const app = await mount({ scopeType: "bot", scopeId: "example-bot" }, { ...prompt, scope_type: "global", scope_id: "*" });
  try {
    await act(async () => { await app.state().resetOverride(); });
    assert.equal(app.requests.filter((request) => request.url.pathname.endsWith("/reset")).length, 0);
    assert.equal(app.changed(), 0);
  } finally { await app.unmount(); }
});

test("the global editor keeps its global scope on reads and writes", async () => {
  const app = await mount({ scopeType: "global" }, { ...prompt, scope_type: "global", scope_id: "*" });
  try {
    await act(async () => { await app.state().saveDraft(); });
    const save = app.requests.find((request) => request.init?.method === "PATCH");
    assert.ok(save);
    const payload = JSON.parse(String(save.init?.body));
    assert.equal(payload.scope_type, "global");
    assert.equal(payload.scope_id, undefined);
    for (const request of app.requests.filter((request) => request.init?.method !== "PATCH")) {
      assert.equal(request.url.searchParams.get("scope_type"), "global");
      assert.equal(request.url.searchParams.has("scope_id"), false);
    }
  } finally { await app.unmount(); }
});

test("retired scoped prompts cannot be saved or removed through the controller", async () => {
  const app = await mount({ scopeType: "bot", scopeId: "example-bot" }, { ...prompt, deprecated: true });
  try {
    await act(async () => { await app.state().saveDraft(); await app.state().resetOverride(); });
    assert.equal(app.requests.some((request) => request.init?.method), false);
  } finally { await app.unmount(); }
});

test("unchanged stale classification is not written over concurrent server changes", async () => {
  const app = await mount({ scopeType: "global" }, {
    ...prompt, scope_type: "global", scope_id: "*", metadata: { sync: "install" },
  });
  try {
    await act(async () => { await app.state().saveDraft(); });
    assert.equal(app.requests.some((request) => request.url.pathname.endsWith("/sync-class")), false);
    assert.equal(app.state().notice?.message, "Prompt saved as a tenant override.");
  } finally { await app.unmount(); }
});

test("explicit export eligibility edits use the separate classification API after saving", async () => {
  const app = await mount({ scopeType: "global" }, { ...prompt, scope_type: "global", scope_id: "*" });
  try {
    await act(async () => {
      app.state().setEditor((draft) => draft && { ...draft, metadataText: '{"sync":"install"}' });
    });
    await act(async () => { await app.state().saveDraft(); });
    const writes = app.requests.filter((request) => request.init?.method);
    assert.deepEqual(writes.map((request) => request.init?.method), ["PATCH", "PUT"]);
    assert.ok(writes[1].url.pathname.endsWith("/sync-class"));
    assert.deepEqual(JSON.parse(String(writes[1].init?.body)), { sync: "install", scope_type: "global" });
    assert.equal(app.state().selectedPrompt?.metadata?.sync, "install");
    assert.equal(app.state().selectedPrompt?.provenance, "tenant_override");
    assert.equal(app.state().hasUnsavedChanges, false);
    assert.equal(app.changed(), 1);
  } finally { await app.unmount(); }
});

test("classification failure reports partial success and keeps the saved body", async () => {
  const app = await mount({ scopeType: "global" }, { ...prompt, scope_type: "global", scope_id: "*" }, true);
  try {
    await act(async () => {
      app.state().setEditor((draft) => draft && { ...draft, body: "Saved {messages}", metadataText: '{"sync":"install"}' });
    });
    await act(async () => { await app.state().saveDraft(); });
    assert.equal(app.state().selectedPrompt?.body, "Saved {messages}");
    assert.equal(app.state().selectedPrompt?.metadata?.sync, undefined);
    assert.equal(app.state().notice?.tone, "error");
    assert.match(app.state().notice?.message ?? "", /Prompt saved as a tenant override.*eligibility update could not be confirmed/);
    assert.equal(app.changed(), 1);
  } finally { await app.unmount(); }
});

test("a managed DB product default cannot be removed as an override", async () => {
  const app = await mount({ scopeType: "global" }, {
    ...prompt, scope_type: "global", scope_id: "*", provenance: "product_default",
  });
  try {
    await act(async () => { await app.state().resetOverride(); });
    assert.equal(app.requests.some((request) => request.url.pathname.endsWith("/reset")), false);
    await act(async () => { await app.state().saveDraft(); });
    assert.equal(app.state().selectedPrompt?.provenance, "tenant_override");
    await act(async () => { await app.state().resetOverride(); });
    assert.equal(app.state().notice?.message, "Override removed. Using the current product default.");
  } finally { await app.unmount(); }
});

test("scoped editor dismissal guards unsaved changes", async () => {
  const app = await mount({ scopeType: "bot", scopeId: "example-bot" });
  try {
    await act(async () => { app.state().setEditor((draft) => draft && { ...draft, body: "unsaved" }); });
    agree = false;
    await act(async () => { await app.state().closeEditor(); });
    assert.equal(app.closed(), 0);
    agree = true;
    await act(async () => { await app.state().closeEditor(); });
    assert.equal(app.closed(), 1);
  } finally { agree = true; await app.unmount(); }
});

test("missing bot scope fails closed without fetching or writing another scope", async () => {
  const app = await mount({ scopeType: "bot" });
  try {
    assert.equal(app.state().detailError, "A bot is required to edit a bot-scoped prompt.");
    await act(async () => { await app.state().saveDraft(); await app.state().resetOverride(); });
    assert.equal(app.requests.length, 0);
  } finally { await app.unmount(); }
});

test("TASK-4302: what's typed while a save is running stays as an unsaved edit", async () => {
  const app = await mount({ scopeType: "bot", scopeId: "example-bot" });
  try {
    const answer = globalThis.fetch;
    let finish = () => {};
    globalThis.fetch = async (input, init) => {
      if (init?.method === "PATCH") await new Promise<void>((resolve) => { finish = resolve; });
      return answer(input, init);
    };
    const type = (body: string) => act(async () => { app.state().setEditor((draft) => draft && { ...draft, body }); });
    await type("First {messages}");
    let saving!: Promise<void>;
    await act(async () => { saving = app.state().saveDraft(); });
    await type("First and more {messages}");
    await act(async () => { finish(); await saving; });
    assert.equal(app.state().selectedPrompt?.body, "First {messages}");
    assert.equal(app.state().editor?.body, "First and more {messages}");
    assert.equal(app.state().hasUnsavedChanges, true);
  } finally { await app.unmount(); }
});

test("TASK-4302: a prompt that didn't load can be loaded again", async () => {
  const app = await mount({ scopeType: "bot", scopeId: "example-bot" }, { ...prompt });
  await app.unmount();
  let failing = true;
  const answer = globalThis.fetch;
  const retried = await mount({ scopeType: "bot", scopeId: "example-bot" });
  try {
    globalThis.fetch = async (input, init) => failing ? Response.json({ detail: "database is down" }, { status: 500 }) : answer(input, init);
    await act(async () => { retried.state().retryDetail(); });
    assert.match(retried.state().detailError ?? "", /database is down/);
    failing = false;
    await act(async () => { retried.state().retryDetail(); });
    assert.equal(retried.state().detailError, null);
    assert.equal(retried.state().editor?.body, prompt.body);
  } finally { await retried.unmount(); }
});
