import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import QuickSystemPromptEditor from "./QuickSystemPromptEditor";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const KEY = "chat.system_prompt_refine_instruction";

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find((el) =>
    el.textContent?.trim() === label || el.getAttribute("aria-label") === label,
  );
  assert.ok(found, `Missing button ${label}`);
  return found;
}

function edit(selector: string, value: string) {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  assert.ok(el, `Missing input ${selector}`);
  const prototype = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  assert.ok(setter);
  setter.call(el, value);
  el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  el.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
}

const draftSelector = "textarea:not([aria-label])";
const instructionSelector = 'textarea[aria-label="Refine instruction text"]';

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let saved = 0;
  await act(async () => root.render(<QuickSystemPromptEditor
    selectedBot="fixture-only" botName="Fixture" isAgentBot={false}
    target={{ kind: "create-persona" }} onClose={() => {}} onSaved={() => { saved++; }}
  />));
  await act(async () => edit(draftSelector, "Original draft"));
  return { saved: () => saved, cleanup: async () => {
    await act(async () => root.unmount());
    host.remove();
  } };
}

function instruction() {
  return document.querySelector<HTMLTextAreaElement>(instructionSelector)?.value;
}

async function click(label: string) {
  await act(async () => button(label).click());
}

test("chat editor loads the exact global instruction on every open, without fallback or inference", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push(String(input));
    assert.equal(String(input), `/api/chat/proxy/v1/prompts/${KEY}?scope_type=global&exact=true`);
    assert.equal(init?.cache, "no-store");
    assert.ok(init?.signal instanceof AbortSignal);
    return Response.json({ body: `Registry instruction ${requests.length}` });
  };
  const ui = await mount();
  try {
    assert.equal(requests.length, 0);
    await click("Refine");
    assert.equal(instruction(), "Registry instruction 1");
    await click("Close");
    await click("Refine");
    assert.equal(instruction(), "Registry instruction 2");
    assert.equal(requests.length, 2);
    assert.equal(ui.saved(), 0);
  } finally { await ui.cleanup(); globalThis.fetch = originalFetch; }
});

for (const failure of ["missing", "blank", "malformed", "network"] as const) {
  test(`chat editor fails closed on ${failure} instruction and retries without stale errors`, async () => {
    const originalFetch = globalThis.fetch;
    let fail = true;
    let requests = 0;
    globalThis.fetch = async (input, init) => {
      requests++;
      assert.match(String(input), /chat\.system_prompt_refine_instruction\?scope_type=global&exact=true$/);
      assert.notEqual(init?.method, "POST");
      if (!fail) return Response.json({ body: "Recovered registry instruction" });
      if (failure === "network") throw new TypeError("fixture network failure");
      if (failure === "missing") return Response.json({ detail: "missing" }, { status: 404 });
      if (failure === "blank") return Response.json({ body: "  " });
      return new Response("not JSON");
    };
    const ui = await mount();
    try {
      await click("Refine");
      assert.equal(instruction(), undefined);
      assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /Refine prompt chat\.system_prompt_refine_instruction/);
      assert.equal(requests, 1);
      fail = false;
      await click("Refine");
      assert.equal(instruction(), "Recovered registry instruction");
      assert.ok(document.querySelector('[role="alert"]') === null);
      assert.doesNotMatch(document.body.textContent ?? "", /Refine prompt chat\.system_prompt_refine_instruction/);
      assert.equal(requests, 2);
      assert.equal(ui.saved(), 0);
    } finally { await ui.cleanup(); globalThis.fetch = originalFetch; }
  });
}

test("chat editor keeps proposal Apply/Discard separate from persistence (fixture completion only)", async () => {
  const originalFetch = globalThis.fetch;
  const completions: unknown[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes(KEY)) return Response.json({ body: "Registered chat instruction" });
    if (url.includes("refine.system_guard")) return Response.json({ body: "Fixture guard" });
    if (url.includes("refine.user_frame")) return Response.json({ body: "{instruction}\n{text_json}" });
    assert.equal(url, "/api/chat/proxy/v1/llm/complete");
    assert.equal(init?.method, "POST");
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.prompt, 'Registered chat instruction\n"Original draft"');
    assert.equal(payload.usage_bot_id, "fixture-only");
    completions.push(payload);
    return Response.json({ content: "Refined proposal" });
  };
  const ui = await mount();
  try {
    await click("Refine");
    // Submit only to the local mocked fetch, never a live model.
    await act(async () => [...document.querySelectorAll("button")].find((el) =>
      el.textContent?.trim() === "Refine" && !el.hasAttribute("aria-expanded"),
    )!.click());
    assert.equal(button("Create persona").disabled, true);
    await click("Discard");
    assert.equal(document.querySelector<HTMLTextAreaElement>(draftSelector)?.value, "Original draft");
    await click("Refine");
    await act(async () => [...document.querySelectorAll("button")].find((el) =>
      el.textContent?.trim() === "Refine" && !el.hasAttribute("aria-expanded"),
    )!.click());
    await click("Apply refinement");
    assert.equal(document.querySelector<HTMLTextAreaElement>(draftSelector)?.value, "Refined proposal");
    assert.equal(completions.length, 2);
    assert.equal(ui.saved(), 0);
  } finally { await ui.cleanup(); globalThis.fetch = originalFetch; }
});

test("successful instruction lookup does not clear an unrelated save error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    if (String(input).includes(KEY)) return Response.json({ body: "Registry instruction" });
    assert.equal(String(input), "/api/chat/proxy/v1/personas");
    throw new Error("Fixture save failed");
  };
  const ui = await mount();
  try {
    await act(async () => edit("input", "Fixture persona"));
    await click("Create persona");
    assert.match(document.body.textContent ?? "", /Fixture save failed/);
    await click("Refine");
    assert.equal(instruction(), "Registry instruction");
    assert.match(document.body.textContent ?? "", /Fixture save failed/);
    assert.equal(ui.saved(), 0);
  } finally { await ui.cleanup(); globalThis.fetch = originalFetch; }
});

test("save & reset: reset failure keeps the save, labels the error, and offers a reset retry", async () => {
  const originalFetch = globalThis.fetch;
  let resetCalls = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/bots/fixture-agent/profile")) {
      const body = init?.method === "PATCH" ? JSON.parse(String(init.body)) : { system_prompt: "Old prompt" };
      return Response.json({ slug: "fixture-agent", system_prompt: body.system_prompt });
    }
    if (url.endsWith("/chat/session/reset")) {
      resetCalls++;
      return resetCalls === 1 ? Response.json({ detail: "upstream boom" }, { status: 500 }) : Response.json({ ok: true });
    }
    throw new Error(`unexpected ${url}`);
  };
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let saved = 0;
  let closed = 0;
  try {
    await act(async () => root.render(<QuickSystemPromptEditor
      selectedBot="fixture-agent" botName="Fixture" isAgentBot={true}
      target={{ kind: "base" }} onClose={() => { closed++; }} onSaved={() => { saved++; }}
    />));
    await act(async () => edit(draftSelector, "New prompt"));
    await click("Save & reset session");
    assert.match(document.body.textContent ?? "", /Saved, but the session reset failed\. Try again\./);
    assert.doesNotMatch(document.body.textContent ?? "", /upstream boom|"detail"/);
    assert.ok(Array.from(document.querySelectorAll("button")).some((b) => b.textContent?.includes("Retry session reset")));
    assert.equal(closed, 0);
    await click("Retry session reset");
    assert.equal(resetCalls, 2);
    assert.equal(saved, 1);
    assert.equal(closed, 1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    globalThis.fetch = originalFetch;
  }
});

test("a save stops once when the stored text changed since the editor opened (TASK-4161)", async () => {
  const originalFetch = globalThis.fetch;
  let stored = "Old prompt";
  const saves: string[] = [];
  globalThis.fetch = async (_input, init) => {
    if (init?.method === "PATCH") {
      stored = JSON.parse(String(init.body)).system_prompt;
      saves.push(stored);
    }
    return Response.json({ slug: "fixture-agent", system_prompt: stored });
  };
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let closed = 0;
  try {
    await act(async () => root.render(<QuickSystemPromptEditor
      selectedBot="fixture-agent" botName="Fixture" isAgentBot={false}
      target={{ kind: "base" }} onClose={() => { closed++; }} onSaved={() => {}}
    />));
    await act(async () => edit(draftSelector, "My prompt"));
    stored = "Their prompt";
    await click("Save");
    assert.deepEqual(saves, []);
    assert.match(document.body.textContent ?? "", /changed somewhere else/);
    assert.equal(document.querySelector<HTMLTextAreaElement>(draftSelector)?.value, "My prompt");
    await click("Save");
    assert.deepEqual(saves, ["My prompt"]);
    assert.equal(closed, 1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    globalThis.fetch = originalFetch;
  }
});
