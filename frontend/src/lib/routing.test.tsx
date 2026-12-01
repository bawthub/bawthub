import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { useRouter } from "./routing";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("useRouter keeps one identity across re-renders so router-keyed effects don't reset", async () => {
  const { createRoot } = await import("react-dom/client");
  const seen: unknown[] = [];
  let bump!: () => void;
  function Probe() {
    const [, setN] = useState(0);
    bump = () => setN((n) => n + 1);
    seen.push(useRouter());
    return null;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><Probe /></MemoryRouter>));
  await act(async () => bump());
  assert.ok(seen.length >= 2);
  assert.equal(seen.at(-1), seen[0]);
  await act(async () => root.unmount());
});

test("shortcut dispatcher cleanup clears a pending chord hint", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../app/NavigationShortcutDispatcher.tsx", import.meta.url), "utf8");
  const cleanup = source.slice(source.lastIndexOf("return () => {"));
  assert.match(cleanup.slice(0, cleanup.indexOf("};")), /clearPending\(\)/);
});
