import assert from "node:assert/strict";
import { after, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { useSelectedThread } from "./useSelectedThread";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => win.happyDOM.abort());

function read(path: string): string | null | undefined {
  let seen: string | null | undefined;
  function Probe() { seen = useSelectedThread(); return null; }
  const root = createRoot(document.createElement("div") as unknown as Element);
  act(() => root.render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/chat/:bot/:thread" element={<Probe />} /></Routes>
    </MemoryRouter>,
  ));
  act(() => root.unmount());
  return seen;
}

test("a literal % in the thread segment yields null instead of throwing URIError", () => {
  assert.equal(read("/chat/snark/100%25"), null);
});

test("a UUID thread segment is still selected", () => {
  const id = "00000000-0000-4000-8000-000000002222";
  assert.equal(read(`/chat/snark/${id}`), id);
});
