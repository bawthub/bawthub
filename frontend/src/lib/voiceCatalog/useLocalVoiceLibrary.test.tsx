import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { useLocalVoiceLibrary } from "./useLocalVoiceLibrary";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

type Library = ReturnType<typeof useLocalVoiceLibrary>;

const BACKEND = "https://voice.example";

function listing(path: string, file: string) {
  return { available: true, path, folders: [{ name: "B", path: "B" }], files: [{ name: file, path: `${path ? `${path}/` : ""}${file}`, size: 1 }] };
}

test("opening a folder hides the previous folder's rows until its own listing arrives", async () => {
  const pending = new Map<string, (r: Response) => void>();
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: string) => new Promise<Response>((resolve) => {
    pending.set(new URL(url).searchParams.get("path") ?? "", resolve);
  })) as typeof fetch;

  let lib: Library | null = null;
  function Probe() {
    lib = useLocalVoiceLibrary(BACKEND, true);
    return null;
  }
  const host = window.document.createElement("div");
  const root = createRoot(host as unknown as Element);
  try {
    await act(async () => { root.render(<Probe />); });
    await act(async () => { pending.get("")!(new Response(JSON.stringify(listing("", "old.wav")))); });
    assert.deepEqual(lib!.entries.map((e) => e.label), ["old"]);

    await act(async () => { lib!.open("B"); });
    assert.equal(lib!.path, "B");
    assert.equal(lib!.loading, true);
    // Length checks, not deepEqual(..., []): that asserts the value is never[]
    // and would narrow the later entries.map(...) to never.
    assert.equal(lib!.entries.length, 0);
    assert.equal(lib!.folders.length, 0);

    await act(async () => { pending.get("B")!(new Response(JSON.stringify(listing("B", "new.wav")))); });
    assert.equal(lib!.loading, false);
    assert.deepEqual(lib!.entries.map((e) => e.path), ["B/new.wav"]);
  } finally {
    await act(async () => { root.unmount(); });
    globalThis.fetch = realFetch;
  }
});
