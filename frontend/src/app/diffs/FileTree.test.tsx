import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const window = new Window({ url: "http://localhost/repos?mode=files" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

test("directories load on expansion and keyboard navigation selects unchanged files", async (t) => {
  const { createRoot } = await import("react-dom/client");
  const { default: FileTree } = await import("./FileTree");
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url, "http://localhost").searchParams.get("path");
    calls.push(path ?? "");
    return Response.json({ path, entries: path === "outside-repo" ? [
      { name: ".unchanged", path: "outside-repo/.unchanged", kind: "file" },
    ] : [
      { name: "outside-repo", path: "outside-repo", kind: "directory" },
      { name: "untracked.txt", path: "untracked.txt", kind: "file" },
      { name: "link", path: "link", kind: "symlink" },
    ], limit: 500, truncated: false, nextOffset: null, limitReached: false });
  });
  const client = new QueryClient();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const selected: string[] = [];
  const key = async (target: HTMLElement, value: string) => act(async () => {
    target.dispatchEvent(new window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }) as unknown as Event);
  });
  try {
    await act(async () => { root.render(<QueryClientProvider client={client}><FileTree selected={null} onSelect={(path) => selected.push(path)} /></QueryClientProvider>); await settle(); });
    await act(async () => { await settle(); });
    assert.deepEqual(calls, [""]);
    const folder = host.querySelector<HTMLElement>('[aria-label="outside-repo"]');
    assert.ok(folder);
    folder.focus();
    await key(folder, "ArrowRight");
    await act(async () => { await settle(); });
    assert.deepEqual(calls, ["", "outside-repo"]);
    assert.equal(folder.getAttribute("aria-expanded"), "true");
    await key(folder, "ArrowDown");
    const file = host.querySelector<HTMLElement>('[aria-label=".unchanged"]');
    assert.ok(file);
    assert.ok(document.activeElement === file);
    await key(file, "Enter");
    assert.deepEqual(selected, ["outside-repo/.unchanged"]);
    await key(file, "ArrowLeft");
    assert.ok(document.activeElement === folder);
    await key(folder, "ArrowLeft");
    assert.equal(folder.getAttribute("aria-expanded"), "false");
    const link = host.querySelector<HTMLElement>('[aria-label="link"]');
    assert.ok(link);
    assert.equal(link.getAttribute("aria-disabled"), "true");
    await key(link, "Enter");
    assert.deepEqual(selected, ["outside-repo/.unchanged"]);
    assert.deepEqual(calls, ["", "outside-repo"]);
  } finally { await act(async () => root.unmount()); host.remove(); client.clear(); }
});
