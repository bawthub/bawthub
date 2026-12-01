import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { CloningStatus } from "./cloningApi";

const window = new Window({ url: "http://localhost/setup" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Event: { configurable: true, value: window.Event },
  CSS: { configurable: true, value: { escape: (s: string) => s, supports: () => false } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const base: CloningStatus = {
  pocket_installed: true, mode: "preset", cloning_available: false, token_present: false,
  download: { state: "idle", bytes: 0, total: null, error: null }, alba_ready: false, restarting: false,
};
const TOKEN = "hf_abcdefghijklmnopqrstuvwxyz0123456789";

async function mount(status: CloningStatus, variant: "setup" | "settings" = "setup") {
  const { VoiceCloningGuide } = await import("./VoiceCloningGuide");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  let changed = 0;
  await act(async () => { root.render(<VoiceCloningGuide status={status} variant={variant} onChanged={() => { changed += 1; }} />); });
  return { host: host as unknown as HTMLElement, root, changed: () => changed };
}

async function submitToken(host: HTMLElement, result: string, status: number) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => { calls.push(url); return new Response(JSON.stringify({ result }), { status }); }) as unknown as typeof fetch;
  const input = host.querySelector('input[name="hf-token"]') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
  await act(async () => { setter.call(input, TOKEN); input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event); });
  const form = host.querySelector("form") as HTMLFormElement;
  await act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
  return calls;
}

test("no token: the four parts, each linked to its exact page", async () => {
  const { host, root } = await mount(base);
  const hrefs = [...host.querySelectorAll("ol a")].map((a) => a.getAttribute("href"));
  assert.deepEqual(hrefs, [
    "https://huggingface.co/join", "https://huggingface.co/login",
    "https://huggingface.co/kyutai/pocket-tts", "https://huggingface.co/settings/tokens/new?tokenType=read",
  ]);
  assert.equal(host.querySelectorAll("ol > li").length, 4);
  const input = host.querySelector('input[name="hf-token"]');
  assert.equal(input?.getAttribute("type"), "password");
  assert.equal(input?.getAttribute("autocomplete"), "off");
  await act(async () => { root.unmount(); });
});

test("each failure shows its own message; terms links back to the terms page", async () => {
  for (const [result, code, pattern] of [
    ["invalid_token", 422, /That token isn't valid/],
    ["terms_not_accepted", 422, /You haven't accepted Kyutai's terms yet/],
    ["network", 502, /Can't reach Hugging Face/],
  ] as const) {
    const { host, root, changed } = await mount(base);
    await submitToken(host, result, code);
    const alert = host.querySelector(`[data-token-error="${result}"]`);
    assert.ok(alert, `${result} shown`);
    assert.match(alert!.textContent ?? "", pattern);
    if (result === "terms_not_accepted") assert.equal(alert!.querySelector("a")?.getAttribute("href"), "https://huggingface.co/kyutai/pocket-tts");
    assert.equal(changed(), 0, "nothing saved on failure");
    assert.equal((host.querySelector('input[name="hf-token"]') as HTMLInputElement).value, "", "rejected token cleared");
    await act(async () => { root.unmount(); });
  }
});

test("success clears the field and reports the change", async () => {
  const { host, root, changed } = await mount(base);
  const calls = await submitToken(host, "ok", 200);
  assert.deepEqual(calls, ["/api/v1/tts/admin/pocket/cloning/token"]);
  assert.equal(changed(), 1);
  assert.equal((host.querySelector('input[name="hf-token"]') as HTMLInputElement).value, "");
  await act(async () => { root.unmount(); });
});

test("download progress, then ready with the Alba preview and settings replace/remove", async () => {
  const downloading = { ...base, token_present: true, mode: "cloning" as const, download: { state: "downloading" as const, bytes: 250e6, total: 1e9, error: null } };
  let m = await mount(downloading);
  assert.match(m.host.textContent ?? "", /Downloading the voice-cloning model/);
  assert.match(m.host.textContent ?? "", /250 MB of 1\.0 GB \(25%\)/);
  assert.ok(m.host.querySelector('input[name="hf-token"]') === null, "no token field while downloading");
  await act(async () => { m.root.unmount(); });

  const ready = { ...downloading, cloning_available: true, alba_ready: true, download: { state: "ready" as const, bytes: 1e9, total: 1e9, error: null } };
  m = await mount(ready, "settings");
  const text = m.host.textContent ?? "";
  assert.match(text, /Voice cloning is on/);
  assert.match(text, /Hear Alba/);
  assert.match(text, /copy a voice from a recording/);
  const buttons = [...m.host.querySelectorAll("button")].map((b) => b.textContent?.trim());
  assert.ok(buttons.includes("Replace token") && buttons.includes("Remove token"));
  await act(async () => { m.root.unmount(); });

  // Setup has no replace/remove.
  m = await mount(ready, "setup");
  assert.ok(![...m.host.querySelectorAll("button")].some((b) => /Replace token/.test(b.textContent ?? "")));
  await act(async () => { m.root.unmount(); });
});

test("cloning already on without a saved token shows it as on, with no token form", async () => {
  const on = { ...base, mode: "cloning" as const, cloning_available: true, alba_ready: true, download: { state: "ready" as const, bytes: 0, total: null, error: null } };
  for (const variant of ["setup", "settings"] as const) {
    const m = await mount(on, variant);
    assert.match(m.host.textContent ?? "", /Voice cloning is on/);
    assert.ok(m.host.querySelector('input[name="hf-token"]') === null, `no token field (${variant})`);
    assert.ok(![...m.host.querySelectorAll("button")].some((b) => /Remove token/.test(b.textContent ?? "")));
    await act(async () => { m.root.unmount(); });
  }
});

test("a failed download keeps the token and offers the form again to retry", async () => {
  const failed = { ...base, token_present: true, mode: "cloning" as const, download: { state: "error" as const, bytes: 10, total: 100, error: "disk full" } };
  for (const variant of ["setup", "settings"] as const) {
    const m = await mount(failed, variant);
    assert.match(m.host.textContent ?? "", /couldn't download: disk full/);
    assert.ok(m.host.querySelector('input[name="hf-token"]') !== null, `${variant}: retry form shown`);
    const calls = await submitToken(m.host, "ok", 200);
    assert.deepEqual(calls, ["/api/v1/tts/admin/pocket/cloning/token"]);
    assert.equal(m.changed(), 1);
    await act(async () => { m.root.unmount(); });
  }
});
