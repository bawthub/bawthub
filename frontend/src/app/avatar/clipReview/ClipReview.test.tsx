import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { NowPlaying } from "@/lib/avatarClipReview";
import { IdleReview } from "../creature/idleReview";
import type { ActiveMotion } from "./activeMotion";

const win = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, localStorage: { configurable: true, value: win.localStorage },
  ResizeObserver: { configurable: true, value: win.ResizeObserver },
  requestAnimationFrame: { configurable: true, value: (f: () => void) => setTimeout(f, 0) },
  cancelAnimationFrame: { configurable: true, value: clearTimeout },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
win.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof win.matchMedia;
mock.module("@/lib/preferences", { namedExports: { usePreferences: () => ({ loading: false, get: (_k: string, d: unknown) => d, set() {} }) } });
globalThis.fetch = (async () => new Response(JSON.stringify({ votes: [] }))) as typeof fetch;

let ClipReview: typeof import("./ClipReview").default;
let motions: typeof import("./activeMotion");
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ default: ClipReview } = await import("./ClipReview"));
  motions = await import("./activeMotion");
  ({ createRoot } = await import("react-dom/client"));
});

/** A motion with the real hold logic: idles 1 to 3 have played, 3 is showing. */
function idling(): ActiveMotion {
  const clips = [1, 2, 3, 4].map((n) => ({ clipId: `idle-${n}`, label: `Idle ${n}` }));
  let playing = "idle-1";
  const nowPlaying = (): NowPlaying => ({ ...clips.find((c) => c.clipId === playing)!, slot: "idle", speed: 1, why: "", mixins: [] });
  const review: IdleReview = new IdleReview({
    nowPlaying, pack: () => undefined, sharedIdles: () => clips,
    hasShared: (id) => clips.some((c) => c.clipId === id),
    chooseIdle: () => { playing = review.heldId ?? playing; },
  });
  for (const c of clips.slice(0, 3)) { playing = c.clipId; review.note(); }
  return { modelPath: "/m.vrm", motion: { review, nowPlaying, setTuning() {} } as unknown as ActiveMotion["motion"] };
}

async function openBar() {
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  act(() => root.render(<ClipReview />));
  await settle();
  const button = (name: string) => (host.querySelector(`button[aria-label="${name}"]`)
    ?? [...host.querySelectorAll("button")].find((b) => b.textContent === name)) as unknown as HTMLButtonElement;
  return {
    button,
    press: async (name: string) => { act(() => button(name).click()); await settle(); },
    close: () => { act(() => root.unmount()); host.remove(); },
  };
}

test("Play resumes a clip an earlier bar left looping (TASK-4831)", async () => {
  const active = idling();
  const { review } = active.motion;
  act(() => motions.setActiveMotion(active));
  let bar = await openBar();
  assert.equal(bar.button("Play").disabled, true, "nothing is held yet");
  await bar.press("Back");
  assert.equal(review.heldId, "idle-2");
  bar.close();

  bar = await openBar();
  assert.equal(review.heldId, "idle-2", "still looping");
  assert.equal(bar.button("Loop").getAttribute("aria-pressed"), "true");
  assert.equal(bar.button("Play").disabled, false);
  await bar.press("Back");
  assert.notEqual(review.heldId, "idle-2", "stepping carries on");
  await bar.press("Play");
  assert.equal(review.heldId, null);
  assert.equal(bar.button("Play").disabled, true);
  bar.close();
});

test("the feedback form lets go of its clip however it closes (TASK-4831)", async () => {
  const active = idling();
  const { review } = active.motion;
  act(() => motions.setActiveMotion(active));
  let bar = await openBar();
  await bar.press("Thumbs down");
  assert.equal(review.heldId, "idle-3");
  await bar.press("Meant the one before: Idle 2");
  assert.equal(review.heldId, "idle-2", "the form's other choice shows instead");
  await bar.press("Cancel");
  assert.equal(review.heldId, null);
  assert.equal(bar.button("Play").disabled, true);

  await bar.press("Thumbs down");
  assert.ok(review.heldId);
  bar.close();
  assert.equal(review.heldId, null, "the bar went away with the form open");

  // A clip the person was already looping stays looping after the form.
  bar = await openBar();
  await bar.press("Back");
  const looping = review.heldId;
  await bar.press("Thumbs down");
  await bar.press("Cancel");
  assert.equal(review.heldId, looping);
  assert.equal(bar.button("Play").disabled, false);
  bar.close();
});
