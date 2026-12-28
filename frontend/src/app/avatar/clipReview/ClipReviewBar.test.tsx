import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import type { NowPlaying } from "@/lib/avatarClipReview";
import ClipReviewBar, { clampOffset } from "./ClipReviewBar";

const window = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let touch = false;
window.matchMedia = (() => ({ matches: touch, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;

test("the view makes room only for a bar that is always on screen in its usual place (TASK-4212)", async () => {
  const rows: (string | null)[] = [];
  const onFixedRow = (row: HTMLElement | null) => rows.push(row && (row.hasAttribute("data-clip-row") ? "row" : "other"));
  localStorage.clear();
  const mouse = mount({ onFixedRow });
  await mouse.render({});
  await mouse.render({ held: true });
  assert.deepEqual(rows, [], "a bar shown by hovering or looping");
  await mouse.press("Pin clip label");
  assert.deepEqual(rows, ["row"], "pinned");
  await mouse.unmount();
  assert.deepEqual(rows, ["row", null], "gone");

  rows.length = 0; touch = true; localStorage.clear();
  const phone = mount({ onFixedRow });
  await phone.render({});
  const floats = () => phone.host.querySelector("[data-clip-review]")!.hasAttribute("data-floats-over-page");
  assert.ok(floats(), "hidden while a message is typed on a phone");
  await phone.press("Thumbs down");
  assert.ok(!floats(), "but not while its own form is typed in");
  assert.deepEqual(rows, ["row"], "touch, and the feedback form changes nothing");
  await phone.render({ offset: { x: 0, y: 90 } });
  assert.deepEqual(rows, ["row", null], "dragged away");
  await phone.render({ offset: null });
  assert.deepEqual(rows, ["row", null, "row"], "put back");
  await phone.unmount();
  touch = false; localStorage.clear();
});

const clip =(n: number): NowPlaying => ({ clipId: `pidle-${n}`, label: `Idle ${n}`, slot: "idle", speed: 1, why: "", mixins: [] });

function mount(props: Partial<React.ComponentProps<typeof ClipReviewBar>>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  const votes: string[] = [];
  const asked: (string | null)[] = [];
  const base: React.ComponentProps<typeof ClipReviewBar> = {
    current: clip(21), previous: clip(33),
    onVote: async (v) => { votes.push(`${v.verdict}:${v.clipId}`); return null; },
    onAsking: (t) => asked.push(t?.clipId ?? null),
  };
  const render = (p: Partial<React.ComponentProps<typeof ClipReviewBar>>) => act(() => { root.render(<ClipReviewBar {...base} {...props} {...p} />); });
  const button = (label: string) => host.querySelector(`button[aria-label="${label}"]`) as unknown as HTMLButtonElement;
  const press = async (label: string, changeTo?: NowPlaying) => {
    await act(async () => { button(label).dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event); });
    if (changeTo) await render({ current: changeTo, previous: clip(21) });
    await act(async () => { button(label).click(); });
  };
  return { host, render, button, press, votes, asked, unmount: () => act(() => root.unmount()) };
}

test("a thumb rates the clip showing when the press began, even if the clip changes before release", async () => {
  const ui = mount({});
  await ui.render({});
  await ui.press("Thumbs up", clip(2));
  assert.deepEqual(ui.votes, ["up:pidle-21"]);

  await ui.render({ current: clip(21), previous: clip(33) });
  await ui.press("Thumbs down", clip(2));
  assert.equal(ui.asked.at(-1), "pidle-21");
  assert.match(ui.host.textContent ?? "", /What was wrong with Idle 21/);
  // The clip that took over is the one offered as the other choice.
  assert.match(ui.host.textContent ?? "", /Meant the one before: Idle 2/);
  await ui.unmount();
});

test("Back, Loop, Play and Forward stay separate from the label pin", async () => {
  let back = 0, forward = 0, resumed = 0, looped = 0;
  const ui = mount({ onLoop: () => looped++, onResume: () => resumed++ });
  await ui.render({ canBack: true, canForward: true, onBack: () => back++, onForward: () => forward++, onResume: () => resumed++ });
  const order = [...ui.host.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(order.slice(0, 4), ["Back", "Loop", "Play", "Forward"]);
  assert.ok(ui.button("Play").disabled);
  assert.equal(ui.button("Loop").getAttribute("aria-pressed"), "false");
  await act(async () => { ui.button("Back").click(); ui.button("Forward").click(); });
  assert.deepEqual([back, forward], [1, 1]);
  assert.equal(ui.button("Pin clip label").getAttribute("aria-pressed"), "false");
  await ui.press("Loop");
  assert.equal(looped, 1);

  await ui.render({ held: true, canBack: false, canForward: true, onBack: () => back++, onForward: () => forward++, onResume: () => resumed++ });
  const mode = () => ui.host.querySelector(".clip-name span")?.textContent;
  assert.equal(mode(), "Looping");
  assert.ok(ui.button("Back").disabled);
  // Pressed while looping; pressing it again changes nothing.
  assert.equal(ui.button("Loop").getAttribute("aria-pressed"), "true");
  await ui.press("Loop");
  assert.equal(looped, 1);
  await ui.press("Pin clip label");
  assert.equal(resumed, 0);
  await ui.press("Play");
  assert.equal(resumed, 1);
  assert.equal(localStorage.getItem("bawthub.avatar.clipLabelPinned"), "1");
  await ui.render({ held: false, current: { ...clip(5), clipId: "talk-5", label: "Talk 5", slot: "talking" } });
  assert.ok(ui.button("Loop").disabled);
  await ui.render({ held: true, current: { ...clip(5), clipId: "talk-5", label: "Talk 5", slot: "talking" } });
  assert.notEqual(mode(), "Looping");
  await ui.render({ held: true, heldId: "pidle-21", current: clip(4) });
  // Another idle fills in while the looped one fades back: never "Auto" while Loop is lit.
  assert.equal(mode(), "Back to loop…");
  await ui.render({ held: false, heldId: null, current: clip(4) });
  assert.equal(mode(), "Auto");
  await ui.unmount();
});

test("a clip already rated shows the vote, and thumbs down edits that feedback with its screenshot (TASK-3639)", async () => {
  const sent: Record<string, unknown>[] = [];
  const ui = mount({
    onCapture: () => "data:image/jpeg;base64,AAAA",
    onVote: async (v) => { sent.push(v); return null; },
    myVotes: { "pidle-21": { verdict: "down", reasons: ["looks_broken"], note: "arms clip", imageAssetId: "ma_0123456789AB", imageUrl: "/api/chat/uploads/ma_0123456789AB" } },
  });
  await ui.render({});
  assert.equal(ui.button("Thumbs down").getAttribute("aria-pressed"), "true");
  assert.equal(ui.button("Thumbs up").getAttribute("aria-pressed"), "false");
  assert.match(ui.host.querySelector("[data-clip-voted]")?.textContent ?? "", /You 👎 with note \+ image/);

  await ui.press("Thumbs down");
  assert.equal((ui.host.querySelector("textarea") as unknown as HTMLTextAreaElement).value, "arms clip");
  assert.equal(ui.host.querySelector('img[alt="Attached screenshot"]')?.getAttribute("src"), "/api/chat/uploads/ma_0123456789AB");
  const send = () => [...ui.host.querySelectorAll("button")].find((b) => b.textContent === "Send") as unknown as HTMLButtonElement;
  await act(async () => { send().click(); });
  assert.equal(sent[0].imageAssetId, "ma_0123456789AB");
  assert.equal(sent[0].image, undefined);
  assert.deepEqual(sent[0].reasons, ["looks_broken"]);

  // A clip with no vote: capture a frame, and it is sent for upload.
  await ui.render({ current: clip(7), previous: clip(21) });
  assert.ok(!ui.host.querySelector("[data-clip-voted]"));
  await ui.press("Thumbs down");
  const capture = [...ui.host.querySelectorAll("button")].find((b) => b.textContent?.includes("Capture frame")) as unknown as HTMLButtonElement;
  await act(async () => { capture.click(); });
  assert.ok(ui.host.querySelector('img[alt="Attached screenshot"]'));
  assert.equal(send().disabled, false, "a screenshot alone is enough to send");
  await act(async () => { send().click(); });
  assert.equal(sent[1].image, "data:image/jpeg;base64,AAAA");
  assert.equal(sent[1].clipId, "pidle-7");
  await ui.unmount();
});

test("switching clips never carries saved feedback to the other clip (TASK-3639)", async () => {
  const sent: Record<string, unknown>[] = [];
  const ui = mount({
    onVote: async (v) => { sent.push(v); return null; },
    myVotes: {
      "pidle-21": { verdict: "down", reasons: ["looks_broken"], note: "arms clip", imageAssetId: "ma_0123456789AB", imageUrl: "/api/chat/uploads/ma_0123456789AB" },
      "pidle-33": { verdict: "up", reasons: [], note: null, imageAssetId: null, imageUrl: null },
    },
  });
  await ui.render({});
  await ui.press("Thumbs down");
  const meant = [...ui.host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Meant the one before")) as unknown as HTMLButtonElement;
  await act(async () => { meant.click(); });
  assert.equal((ui.host.querySelector("textarea") as unknown as HTMLTextAreaElement).value, "");
  assert.ok(!ui.host.querySelector('img[alt="Attached screenshot"]'));
  await ui.unmount();
});

test("TASK-3661: a dragged clip bar stays inside the window", () => {
  const natural = { left: 8, top: 100, width: 300, height: 120 };
  assert.deepEqual(clampOffset({ x: 50, y: 40 }, natural, 1440, 900), { x: 50, y: 40 });
  assert.deepEqual(clampOffset({ x: -500, y: -500 }, natural, 1440, 900), { x: -8, y: -100 });
  // Its whole width and its top row stay on screen.
  assert.deepEqual(clampOffset({ x: 5000, y: 5000 }, natural, 1440, 900), { x: 1132, y: 752 });
  // Wider than the window: pinned to the left edge.
  assert.deepEqual(clampOffset({ x: 100, y: 0 }, { ...natural, width: 500 }, 390, 800), { x: -8, y: 0 });
  // With its form open, all of it stays above the keyboard.
  assert.deepEqual(clampOffset({ x: 0, y: 330 }, natural, 390, 416, 44), { x: 0, y: 196 });
  // Never up under the app's bars, even when it is taller than the room left.
  assert.deepEqual(clampOffset({ x: 0, y: -100 }, natural, 390, 416, 44), { x: 0, y: -56 });
  assert.deepEqual(clampOffset({ x: 0, y: 0 }, natural, 390, 110, 44), { x: 0, y: -56 });
});

test("TASK-4606: a dragged clip bar never covers the message box, and keeps its saved place", async () => {
  const saved: unknown[] = [];
  const bar = mount({ offset: { x: 0, y: 700 }, onOffset: (o) => saved.push(o) });
  await bar.render({});
  const el = bar.host.querySelector("[data-clip-review]") as unknown as HTMLElement;
  const moved = () => Number(/, (-?\d+)px/.exec(el.style.transform)?.[1] ?? 0);
  el.getBoundingClientRect = () => ({ left: 8, top: 100 + moved(), width: 300, height: 60 }) as DOMRect;
  const bottom = () => 160 + moved();
  await bar.render({ boxHeight: 120 });
  assert.equal(bottom(), window.innerHeight - 120, "all of it sits on the box");
  await bar.render({ boxHeight: 200 });
  assert.equal(bottom(), window.innerHeight - 200, "and moves up as the box grows");
  await bar.render({ boxHeight: 0 });
  assert.equal(100 + moved(), window.innerHeight - 48, "no box: its top row stays in the window");
  assert.deepEqual(saved, []);
  await bar.unmount();
});
