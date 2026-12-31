/** TASK-4735: Settings > Bot secrets says what each one is for, shows one on a tap, and adds or edits them. */
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ConfirmHost } from "@/lib/ui/confirmAction";
import { useAppStore } from "@/lib/useAppStore";
import SecretsSettingsPage from "./page";

const VALUE = "made-up Value 42!";
const secret = (name: string, more: object = {}) => ({
  name, updated_at: "2026-01-02T00:00:00Z", created_at: "2026-01-02T00:00:00Z", expires_at: null, purpose: null, asked_by: null, added_by: null, ...more,
});
let secrets: object[] = [];
let sent: { method: string; url: string; body: Record<string, unknown> }[] = [];
let answer: () => Response = () => Response.json({});

beforeEach(() => {
  useAppStore.setState({ selectedUser: "alice" });
  sent = [];
  answer = () => Response.json({ value: VALUE, expires_at: null });
  secrets = [
    secret("wiki-token", { purpose: "Post release notes to the wiki", asked_by: "helper" }),
    secret("old-key"),
    secret("mine", { purpose: "Sample login", added_by: "alice" }),
  ];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/admin-access")) return Response.json({ isAdmin: true });
    if (/bots(\?|$)/.test(url)) return Response.json({ data: [{ slug: "helper", name: "Helper" }] });
    if (/\/bot-secrets(\?|$)/.test(url)) return Response.json({ secrets });
    if (url.includes("/bot-secrets/")) {
      sent.push({ method: String(init?.method), url, body: init?.body ? JSON.parse(String(init.body)) : {} });
      return answer();
    }
    return Response.json({});
  }) as typeof fetch;
});

const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); };

async function open(t: { after: (fn: () => Promise<void>) => void }) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(async () => { await act(async () => root.unmount()); host.remove(); client.clear(); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><SecretsSettingsPage /><ConfirmHost /></MemoryRouter></QueryClientProvider>));
  await settle();
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const tap = async (label: string) => {
    const button = [...(dialog() ?? host).querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label);
    assert.ok(button, `${label} button`);
    await act(async () => button.click());
    await settle();
  };
  const field = (label: string) => {
    const found = [...dialog()!.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))?.querySelector("input");
    assert.ok(found, `${label} field`);
    return found;
  };
  const type = async (label: string, text: string) => {
    const input = field(label);
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    });
  };
  return { host, dialog, tap, field, type };
}

test("each row says what it is for and where it came from, and no value is fetched", async (t) => {
  const { host } = await open(t);
  const [wiki, old, mine] = [...host.querySelectorAll("li")].map((row) => row.textContent ?? "");
  assert.match(wiki, /Post release notes to the wiki.*wiki-token.*never expires.*Asked for by.*Helper/i);
  assert.match(old, /Say what this is for.*old-key/);
  assert.doesNotMatch(old, /Asked for|Added by/);
  assert.match(mine, /Added by you/);
  assert.deepEqual(sent, []);
});

test("Show asks for that one value and Hide drops it", async (t) => {
  const { host, tap } = await open(t);
  await tap("Show wiki-token");
  assert.deepEqual(sent.map((s) => s.method), ["POST"]);
  assert.match(sent[0].url, /\/bot-secrets\/wiki-token\/reveal/);
  assert.ok(host.textContent?.includes(VALUE));
  await tap("Hide wiki-token");
  assert.ok(!host.textContent?.includes(VALUE));
  await tap("Show wiki-token");
  await tap("Edit old-key");
  assert.ok(!host.textContent?.includes(VALUE), "no value stays up behind another secret's dialog");
});

test("asking to delete one drops every shown value, and Cancel doesn't bring it back", async (t) => {
  const { host, tap } = await open(t);
  await tap("Show wiki-token");
  await tap("Delete old-key");
  assert.match(document.body.textContent ?? "", /Delete the secret “old-key”/);
  assert.ok(!host.textContent?.includes(VALUE));
  await tap("Cancel");
  assert.ok(!host.textContent?.includes(VALUE));
  assert.deepEqual(sent.map((s) => s.method), ["POST"], "nothing was deleted");
});

test("a refused Show says why on its row", async (t) => {
  answer = () => Response.json({ detail: "gone" }, { status: 404 });
  const { host, tap } = await open(t);
  await tap("Show old-key");
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /deleted/);
});

test("Add names it from its purpose, never replaces one, and keeps the form when the name is taken", async (t) => {
  answer = () => Response.json({ detail: "exists" }, { status: 409 });
  const { tap, type, field, dialog } = await open(t);
  await tap("Add a secret");
  await type("What is it for?", "Sample upload key");
  assert.equal(field("Name").value, "sample-upload-key");
  await type("Password or key", VALUE);
  await tap("Add secret");
  assert.equal(sent[0].method, "PUT");
  assert.deepEqual(sent[0].body, { value: VALUE, purpose: "Sample upload key", create_only: true });
  assert.match(dialog()?.textContent ?? "", /already a secret named sample-upload-key/);
  answer = () => Response.json({ expires_at: null });
  await type("Name", "Other Key");
  assert.doesNotMatch(dialog()?.textContent ?? "", /already a secret named/);
  assert.equal(field("Password or key").value, VALUE);
  await tap("Add secret");
  assert.match(sent[1].url, /\/bot-secrets\/other-key$/);
  assert.equal(dialog(), null);
});

test("Say what this is for opens Edit, which sends only the purpose", async (t) => {
  const { tap, type, dialog } = await open(t);
  await tap("Say what this is for");
  assert.match(dialog()?.textContent ?? "", /Edit secret.*old-key/);
  await type("What is it for?", "Old sample key");
  await tap("Save");
  assert.deepEqual(sent.map((s) => [s.method, s.body]), [["PATCH", { purpose: "Old sample key" }]]);
  assert.equal(dialog(), null);
});
