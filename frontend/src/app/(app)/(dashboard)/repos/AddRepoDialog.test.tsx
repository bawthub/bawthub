import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { TrackedRepoWithSummary } from "./api";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("empty workspace offers clone; mounted popup guards dismissal and source switching until clone finishes", async (t) => {
  const { createRoot } = await import("react-dom/client");
  const { default: AddRepoDialog } = await import("./AddRepoDialog");
  let finish!: (response: Response) => void;
  const clone = new Promise<Response>((resolve) => { finish = resolve; });
  const requests: Array<{ url: string; body?: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === "/api/repos/clone") return clone;
    return Response.json({ path: "", parentPath: null, isGitRepo: false, entries: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const added: string[] = [];
  let closes = 0;
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <AddRepoDialog open repos={[]} onAdded={(id) => added.push(id)} onClose={() => { closes += 1; }} />
      </QueryClientProvider>,
    ));
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(host.contains(dialog), false, "popup is portaled outside a split pane");
    const input = document.querySelector<HTMLInputElement>('input[name="url"]');
    assert.ok(input);
    assert.equal(input.required, true);
    assert.ok(input.closest("label"));
    const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]');
    assert.ok(submit);
    assert.equal(submit.disabled, true);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    assert.ok(setter);
    await act(async () => {
      setter.call(input, "https://github.com/org/project.git");
      input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
      input.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    });
    assert.equal(submit.disabled, false);
    await act(async () => submit.click());
    assert.equal(submit.disabled, true);
    assert.match(document.querySelector('[role="status"]')?.textContent ?? "", /Cloning in the workspace/);
    assert.ok(document.querySelector('[role="progressbar"]') === null, "no invented percentage");
    const close = document.querySelector<HTMLButtonElement>('[aria-label="Close add repository dialog"]');
    assert.ok(close);
    assert.equal(close.disabled, true);
    const browse = [...document.querySelectorAll("button")].find((button) => button.textContent === "Browse folders");
    assert.ok(browse);
    assert.equal(browse.disabled, true);
    await act(async () => {
      close.click();
      browse.click();
      document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
      const backdrop = dialog.parentElement;
      assert.ok(backdrop);
      backdrop.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }) as unknown as Event);
      backdrop.click();
    });
    assert.equal(closes, 0);
    assert.ok(document.querySelector('input[name="url"]'));
    assert.deepEqual(requests.find((entry) => entry.url === "/api/repos/clone")?.body, { url: "https://github.com/org/project.git" });
    await act(async () => finish(Response.json({ repo: { id: "cloned", name: "project", path: "project" } }, { status: 201 })));
    assert.deepEqual(added, ["cloned"]);
    assert.equal(closes, 1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
  }
});

test("safe clone failures keep the form open, offer connection help, and allow browse recovery", async (t) => {
  const { createRoot } = await import("react-dom/client");
  const { default: AddRepoDialog } = await import("./AddRepoDialog");
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === "/api/repos/clone") return Response.json({ error: "GitHub is not connected." }, { status: 503 });
    return Response.json({ path: "", parentPath: null, isGitRepo: false, entries: [{ name: "existing", path: "existing", isGitRepo: true }] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let closes = 0;
  const render = (repos: TrackedRepoWithSummary[]) => root.render(
    <QueryClientProvider client={client}>
      <AddRepoDialog open repos={repos} onAdded={() => {}} onClose={() => { closes += 1; }} />
    </QueryClientProvider>,
  );
  try {
    await act(async () => render([]));
    const input = document.querySelector<HTMLInputElement>('input[name="url"]');
    assert.ok(input);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    assert.ok(setter);
    await act(async () => {
      setter.call(input, "https://github.com/org/project.git");
      input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
      input.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    });
    const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]');
    assert.ok(submit);
    await act(async () => submit.click());
    const error = document.querySelector('[role="alert"]');
    assert.ok(error);
    assert.equal(error.textContent, "GitHub is not connected.");
    assert.equal(closes, 0);
    const help = document.querySelector<HTMLAnchorElement>('a[href="/settings/models"]');
    assert.ok(help);
    const recovery = [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("recover an existing clone"));
    assert.ok(recovery);
    await act(async () => recovery.click());
    assert.ok(document.querySelector('input[name="url"]') === null);
    assert.match(document.body.textContent ?? "", /existing/);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
  }
});

test("idle dismissal works by Escape and backdrop and returns focus to the trigger", async (t) => {
  const { createRoot } = await import("react-dom/client");
  const { default: AddRepoDialog } = await import("./AddRepoDialog");
  t.mock.method(globalThis, "fetch", async () => Response.json({ path: "", parentPath: null, isGitRepo: false, entries: [] }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const trigger = document.createElement("button");
  trigger.textContent = "Add repository";
  const host = document.createElement("div");
  host.style.containerType = "inline-size";
  document.body.append(trigger, host);
  trigger.focus();
  const root = createRoot(host);
  let closes = 0;
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <AddRepoDialog open repos={[]} onAdded={() => {}} onClose={() => { closes += 1; }} />
      </QueryClientProvider>,
    ));
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(host.contains(dialog), false);
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
    });
    assert.equal(closes, 1);
    const backdrop = dialog.parentElement;
    assert.ok(backdrop);
    await act(async () => {
      backdrop.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }) as unknown as Event);
      backdrop.click();
    });
    assert.equal(closes, 2);
    await act(async () => root.unmount());
    assert.ok(document.activeElement === trigger);
  } finally {
    await act(async () => root.unmount());
    trigger.remove();
    host.remove();
    client.clear();
  }
});

test("an established workspace still defaults to browsing", async (t) => {
  const { createRoot } = await import("react-dom/client");
  const { default: AddRepoDialog } = await import("./AddRepoDialog");
  t.mock.method(globalThis, "fetch", async () => Response.json({ path: "", parentPath: null, isGitRepo: false, entries: [] }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <AddRepoDialog open repos={[{ id: "tracked", name: "project", path: "project", createdAt: "", summary: {} }]} onAdded={() => {}} onClose={() => {}} />
      </QueryClientProvider>,
    ));
    assert.ok(document.querySelector('input[name="url"]') === null);
    assert.ok(document.querySelector('[aria-label="Repository path"]'));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
  }
});
