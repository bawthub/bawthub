/** TASK-3047: the follower card shows exactly where the call's chat composer is not on screen. */
import { win } from "./RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { followerPlacement, followerStateWord } from "./CallFollowerCard";
import { composerOnScreen, useComposerPresence, useComposerPresenceReport } from "./callComposerPresence";
import { ViewportOverlay } from "@/lib/ui/ViewportOverlay";
import { Window } from "happy-dom";


type Cb = (entries: { isIntersecting: boolean; intersectionRatio: number }[]) => void;
const observers: Cb[] = [];
(globalThis as Record<string, unknown>).IntersectionObserver = class {
  constructor(cb: Cb) { observers.push(cb); }
  observe() {}
  disconnect() {}
};

function Composer({ bot }: { bot: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useComposerPresenceReport(bot, ref);
  return <div ref={ref} />;
}

const shownFor = (bot: string | null, live = true) =>
  followerPlacement({ live, bot, composerVisible: composerOnScreen(useComposerPresence.getState().visible, bot, useComposerPresence.getState().covered), popped: false });

test("card is absent while the call's composer is on screen, present on Tasks and in another chat, gone when the call ends", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  // Tasks: no composer mounted at all.
  assert.equal(shownFor("sample-bot"), "page");
  // The call's chat: its composer intersects the viewport.
  await act(async () => root.render(<Composer bot="sample-bot" />));
  await act(async () => observers.at(-1)!([{ isIntersecting: true, intersectionRatio: 1 }]));
  assert.equal(shownFor("sample-bot"), null);
  // Scrolled or covered off screen: the card returns.
  await act(async () => observers.at(-1)!([{ isIntersecting: false, intersectionRatio: 0 }]));
  assert.equal(shownFor("sample-bot"), "page");
  // Another chat: a different bot's composer does not count.
  await act(async () => root.render(<Composer bot="other" />));
  await act(async () => observers.at(-1)!([{ isIntersecting: true, intersectionRatio: 1 }]));
  assert.equal(shownFor("sample-bot"), "page");
  // Split panes with the call's chat visible: no card.
  await act(async () => root.render(<><Composer bot="other" /><Composer bot="sample-bot" /></>));
  await act(async () => observers.at(-1)!([{ isIntersecting: true, intersectionRatio: 1 }]));
  assert.equal(shownFor("sample-bot"), null);
  // Unmounting clears the registry.
  await act(async () => root.unmount());
  assert.deepEqual(useComposerPresence.getState().visible, []);
  // Call over: nothing anywhere.
  assert.equal(shownFor("sample-bot", false), null);
  assert.equal(shownFor(null), null);
});

test("a dialog portaled over the call's composer brings the card back; an anchored menu does not", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<Composer bot="sample-bot" />));
  await act(async () => observers.at(-1)!([{ isIntersecting: true, intersectionRatio: 1 }]));
  assert.equal(shownFor("sample-bot"), null);
  // The composer still "intersects" under the dialog's backdrop; the open overlay is the signal.
  await act(async () => root.render(<><Composer bot="sample-bot" /><ViewportOverlay onClose={() => {}}><div role="dialog" /></ViewportOverlay></>));
  assert.equal(useComposerPresence.getState().covered, true);
  assert.equal(shownFor("sample-bot"), "page");
  // Closing the dialog hides the card again (event-driven, no re-observe needed).
  await act(async () => root.render(<Composer bot="sample-bot" />));
  assert.equal(shownFor("sample-bot"), null);
  // The call menu's transparent click-catcher (covers={false}) doesn't count.
  await act(async () => root.render(<><Composer bot="sample-bot" /><ViewportOverlay covers={false} onClose={() => {}}><div /></ViewportOverlay></>));
  assert.equal(shownFor("sample-bot"), null);
  await act(async () => root.unmount());
  host.remove();
});

test("an overlay opened from a pop-out window renders, takes Escape and focuses in that window", async () => {
  const pip = new Window({ url: "https://example.test/pip" });
  const trigger = pip.document.createElement("button");
  pip.document.body.appendChild(trigger);
  trigger.focus();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let closed = 0;
  const pipDoc = pip.document as unknown as Document;
  await act(async () => root.render(<ViewportOverlay ownerDocument={pipDoc} covers={false} onClose={() => { closed++; }}><div data-testid="call-menu" /></ViewportOverlay>));
  assert.ok(pip.document.querySelector("[data-testid=call-menu]"), "menu is in the pop-out document");
  assert.ok(document.querySelector("[data-testid=call-menu]") === null, "not in the opener's");
  // Escape in the opener does nothing; Escape in the pop-out closes it.
  window.dispatchEvent(Object.assign(new win.KeyboardEvent("keydown", { key: "Escape", cancelable: true })) as unknown as Event);
  assert.equal(closed, 0);
  pip.dispatchEvent(new pip.KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  assert.equal(closed, 1);
  await act(async () => root.unmount());
  assert.ok(pip.document.activeElement === trigger, "focus returns to the trigger in the pop-out");
  host.remove();
  await pip.happyDOM.close();
});

test("a popped-out call shows the card in its window, wherever the chat is", () => {
  assert.equal(followerPlacement({ live: true, bot: "sample-bot", composerVisible: true, popped: true }), "window");
  assert.equal(followerPlacement({ live: false, bot: "sample-bot", composerVisible: false, popped: true }), null);
});

test("header state is one word per call state", () => {
  assert.equal(followerStateWord("connecting"), "Connecting…");
  assert.equal(followerStateWord("listening"), "Listening");
  assert.equal(followerStateWord("talking"), "Hearing you");
  assert.equal(followerStateWord("review"), "About to send");
  assert.equal(followerStateWord("thinking"), "Thinking");
  assert.equal(followerStateWord("speaking"), "Talking");
  assert.equal(followerStateWord("muted"), "Muted");
});
