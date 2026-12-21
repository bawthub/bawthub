import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import ClipVotesReview from "./ClipVotesReview";

const window = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const vote = { id: "v1", clipId: "pidle-34", clipLabel: "Idle 34", slot: "idle", speed: 1, verdict: "down", reasons: [], note: "feet slide", createdAt: "2026-12-20T21:00:00Z" };

// TASK-3639: the toolbar's Feedback history is the same list, only the viewer's votes, and a row loops its clip.
test("mine reads only the caller's votes, skips the undo list, and Loop is offered only for idle clips", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    return { json: async () => (String(url).includes("clip-votes") ? { votes: [vote, { ...vote, id: "v2", clipId: "wave-1", clipLabel: "Wave", slot: "gesture" }] } : { rows: [] }) };
  }) as unknown as typeof fetch;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  const picked: string[] = [];
  await act(async () => { root.render(<ClipVotesReview modelPath="m.vrm" mine onPick={(id) => picked.push(id)} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });

  assert.ok(urls.some((u) => u.includes("clip-votes?mine=1&modelPath=m.vrm")));
  assert.equal(host.textContent?.includes("Changed by votes"), false);
  assert.ok(host.textContent?.includes("feet slide"));
  // Only the idle clip offers Loop; a gesture plays on its own.
  const loops = host.querySelectorAll("[data-clip-vote-loop]");
  assert.equal(loops.length, 1);
  (loops[0] as unknown as HTMLElement).click();
  assert.deepEqual(picked, ["pidle-34"]);
  act(() => root.unmount());
});
