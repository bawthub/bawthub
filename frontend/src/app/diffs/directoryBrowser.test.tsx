import assert from "node:assert/strict";
import { mock, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DiffDocumentEntry } from "./document";

const window = new Window({ url: "http://localhost/", width: 1440, height: 900 });
class NoObserver { observe() {} unobserve() {} disconnect() {} }
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  localStorage: { configurable: true, value: window.localStorage },
  navigator: { configurable: true, value: window.navigator },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  requestAnimationFrame: { configurable: true, value: (run: () => void) => setTimeout(run, 0) },
  cancelAnimationFrame: { configurable: true, value: (id: number) => clearTimeout(id) },
  ResizeObserver: { configurable: true, value: NoObserver },
  IntersectionObserver: { configurable: true, value: NoObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let width = 1440;
Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });

const entry = (path: string, overrides: Partial<DiffDocumentEntry> = {}): DiffDocumentEntry => ({
  id: path, repoKey: "sample", repoLabel: "sample", path, oldPath: null, disk: { repoId: "r1", path }, changeKind: "modified",
  additions: 3, deletions: 1, source: { kind: "commit", repoId: "r1", taskRef: "TASK-1", commit: null }, sourceLabel: "Task commits",
  groupKey: "sample", groupLabel: "sample", hasContent: true, binary: false, truncated: false, content: null, ...overrides,
});
const entries = [entry("src/app/a.ts"), entry("src/app/b.ts"), entry("src/old/gone.ts", { changeKind: "deleted" })];

const DISK: Record<string, string[]> = {
  "": ["src/", "README.md"],
  src: ["src/app/", "src/empty/"],
  "src/app": ["src/app/a.ts", "src/app/b.ts", "src/app/same.ts"],
  "src/empty": [],
};
function serve(url: string) {
  const { pathname, searchParams } = new URL(url, "http://localhost");
  if (pathname === "/api/repos/tracked") return Response.json({ repos: [{ id: "r1", name: "Sample repo" }] });
  if (pathname === "/api/repos/r1/files/search") {
    const paths = Object.values(DISK).flat().filter((path) => !path.endsWith("/") && path.includes(searchParams.get("q")!));
    return Response.json({ paths, total: paths.length });
  }
  if (pathname === "/api/repos/r1/files/tree" || pathname === "/api/repos/files/tree") {
    const path = searchParams.get("path")!;
    const names = pathname === "/api/repos/files/tree"
      ? path === "scratch/site" ? ["scratch/site/a.ts", "scratch/site/unchanged.ts"] : undefined
      : DISK[path];
    if (!names) return Response.json({ error: "gone" }, { status: 404 });
    return Response.json({ path, limit: 500, truncated: false, nextOffset: null, limitReached: false, entries: names.map((name) => {
      const full = name.replace(/\/$/, "");
      return { name: full.split("/").pop(), path: full, kind: name.endsWith("/") ? "directory" : "file" };
    }) });
  }
  if (pathname === "/api/repos/r1/file" || pathname === "/api/repos/files/content") return Response.json({ kind: "text", text: "unchanged words", truncated: false });
  throw new Error(`unexpected request ${url}`);
}

async function open(run: (view: {
  host: HTMLElement; settle: () => Promise<void>; click: (target: Element | null | undefined) => Promise<void>;
  button: (name: string | RegExp) => HTMLElement | undefined; row: (name: string) => HTMLElement | null; type: (text: string) => Promise<void>;
}) => Promise<void>, shown: DiffDocumentEntry[] = entries) {
  const { createRoot } = await import("react-dom/client");
  const { default: Viewer } = await import("./ContinuousDiffViewer");
  mock.method(globalThis, "fetch", async (url: string) => serve(url));
  const client = new QueryClient();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); };
  const click = async (target: Element | null | undefined) => {
    assert.ok(target, "nothing to click");
    await act(async () => { target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event); });
    await settle();
  };
  try {
    await act(async () => { root.render(<QueryClientProvider client={client}><Viewer entries={shown} title="Sample changes" /></QueryClientProvider>); });
    await settle();
    await run({
      host, settle, click,
      button: (name) => [...host.querySelectorAll<HTMLElement>("button, [role=button]")].find((el) => {
        const words = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
        return typeof name === "string" ? words === name : name.test(words);
      }),
      row: (name) => host.querySelector<HTMLElement>(`[role=treeitem][aria-label="${name}"]`),
      type: async (text) => {
        const input = host.querySelector<HTMLInputElement>("input[type=search]")!;
        await act(async () => {
          Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, text);
          input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
          await new Promise((done) => setTimeout(done, 250));
        });
        await settle();
      },
    });
  } finally { await act(async () => root.unmount()); host.remove(); client.clear(); mock.restoreAll(); }
}

test("a folder in a file's path opens the Directory tab there, with what changed marked", async () => {
  await open(async ({ host, click, button, row }) => {
    await click(button("Open folder sample/src/app"));
    assert.equal(host.querySelector('[role=tab][aria-selected="true"]')?.textContent, "Directory");
    assert.equal(row("Sample repo"), null);
    assert.equal(row("src/app")?.getAttribute("aria-expanded"), "true");
    assert.ok(document.activeElement === row("src/app"));
    assert.match(row("a.ts")!.textContent!, /\+3.*−1/);
    assert.equal(row("same.ts")!.textContent, "same.ts");
    await click(row("src/app"));
    assert.match(row("src/app")!.textContent!, /2 changed/);
    await click(button("Parent folder"));
    assert.equal(row("src")?.getAttribute("aria-expanded"), "true");
  });
});

test("an unchanged file opens over the changes and Back returns to them; a changed one shows its diff", async () => {
  await open(async ({ host, click, button, row }) => {
    await click(button("Open folder sample/src/app"));
    const reader = host.querySelector<HTMLElement>('[aria-label="Sample changes — diff document"]')!;
    await click(row("same.ts"));
    assert.match(host.textContent!, /unchanged words/);
    assert.match(host.textContent!, /On disk now · Not changed in these commits/);
    assert.ok(reader.hasAttribute("inert"));
    assert.equal(row("same.ts")!.getAttribute("aria-selected"), "true");
    await click(button(/Back to changes/));
    assert.ok(!reader.hasAttribute("inert"));
    assert.doesNotMatch(host.textContent!, /unchanged words/);
    await click(row("same.ts"));
    await click(row("b.ts"));
    assert.doesNotMatch(host.textContent!, /unchanged words/);
    assert.equal(row("b.ts")!.getAttribute("aria-selected"), "true");
  });
});

test("a folder that is gone says so and still leads to its diffs", async () => {
  await open(async ({ host, click, button, row }) => {
    await click(button("Open folder sample/src/old"));
    assert.match(host.textContent!, /src\/old isn’t on disk now/);
    assert.equal(row("src/old")?.getAttribute("aria-expanded"), "true");
    await click(button(/gone\.ts.*Deleted · View diff/));
    assert.match(host.querySelector('[aria-label^="Current file"]')!.getAttribute("aria-label")!, /gone\.ts, 3 of 3/);
  });
});

test("the filter searches the whole repository and clears back to the tree", async () => {
  await open(async ({ host, click, button, row, type }) => {
    await click([...host.querySelectorAll("[role=tab]")].at(-1));
    await type("same");
    assert.ok(row("same.ts"));
    assert.ok(!row("a.ts"));
    await type("nothing-like-it");
    assert.match(host.textContent!, /No files match “nothing-like-it”/);
    await click(button("Clear filter"));
    assert.ok(row("a.ts"));
  });
});

test("on a narrow screen a folder opens in the Files sheet, and picking a file closes it", async () => {
  width = 390;
  try {
    await open(async ({ host, click, button, row }) => {
      await click(button("Open folder sample/src/app"));
      assert.ok(host.querySelector('[role=dialog][aria-label="Files"]'));
      await click(row("same.ts"));
      assert.ok(!host.querySelector("[role=dialog]"));
      assert.match(host.textContent!, /unchanged words/);
    });
  } finally { width = 1440; }
});

test("outside the mount, the Directory tab remains and explains why it cannot list files", async () => {
  await open(async ({ host, button, click }) => {
    assert.equal(button(/^Open folder/), undefined);
    await click(button("Directory"));
    assert.match(host.textContent!, /The folder isn.t available in the mounted files/);
  }, entries.map((item) => ({ ...item, disk: null })));
});

test("chat scratch files browse the mounted folder, filter, and preview without a tracked repo", async () => {
  await open(async ({ host, button, click, row, type }) => {
    await click(button("Directory"));
    assert.equal(button(/^Changed files/)?.getAttribute("role"), "tab");
    assert.match(row("a.ts")!.textContent!, /\+3.*−1/);
    await type("unchanged");
    assert.equal(row("a.ts"), null);
    await click(row("unchanged.ts"));
    assert.match(host.textContent!, /unchanged words/);
    assert.match(host.textContent!, /Not changed in these diffs/);
  }, [entry("site/a.ts", { disk: { repoId: null, path: "scratch/site/a.ts" },
    source: { kind: "snapshot", turnId: "t1", snapshotVersion: null, capturedAt: null } })]);
});
