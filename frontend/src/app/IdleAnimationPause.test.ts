import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { IDLE_LOOP_ATTR, startIdleAnimationPause } from "./IdleAnimationPause";

class FakeElement {
  attrs = new Set<string>();
  animations: Animation[] = [];
  hasAttribute(name: string) { return this.attrs.has(name); }
  setAttribute(name: string) { this.attrs.add(name); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  getAnimations() { return this.animations; }
}

function animate(el: FakeElement, iterations: number): Animation {
  const a = { effect: { target: el, getTiming: () => ({ iterations }) } } as unknown as Animation;
  el.animations.push(a);
  return a;
}

function setup() {
  const listeners = new Map<string, (e?: Event) => void>();
  (globalThis as { window?: unknown }).window = {
    addEventListener: (ev: string, fn: (e?: Event) => void) => listeners.set(ev, fn),
    removeEventListener: (ev: string) => listeners.delete(ev),
  };
  const elements: FakeElement[] = [];
  const root = {
    dataset: {} as Record<string, string>,
    querySelectorAll: () => elements.filter((el) => el.hasAttribute(IDLE_LOOP_ATTR)),
  } as unknown as HTMLElement;
  const source = { getAnimations: () => elements.flatMap((el) => el.animations) };
  return { listeners, elements, root, source };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("pauses after the quiet time and resumes on input (TASK-2980)", async () => {
  const { listeners, root, source } = setup();
  const stop = startIdleAnimationPause(root, 20, source);
  assert.equal("idle" in root.dataset, false);
  await wait(40);
  assert.equal("idle" in root.dataset, true);
  listeners.get("pointerdown")?.();
  assert.equal("idle" in root.dataset, false);
  stop();
  assert.equal(listeners.size, 0);
});

test("only looping animations pause; one-shot entrances run to the end (TASK-3310)", async () => {
  const { listeners, elements, root, source } = setup();
  const spinner = new FakeElement();
  const settled = new FakeElement();
  animate(spinner, Infinity);
  animate(settled, 1);
  elements.push(spinner, settled);
  const stop = startIdleAnimationPause(root, 20, source);
  await wait(40);
  assert.equal(spinner.hasAttribute(IDLE_LOOP_ATTR), true);
  assert.equal(settled.hasAttribute(IDLE_LOOP_ATTR), false);

  // A notice arrives while idle: its fade-in must not be tagged.
  const toast = new FakeElement();
  animate(toast, 1);
  elements.push(toast);
  listeners.get("animationstart")?.({ target: toast } as unknown as Event);
  assert.equal(toast.hasAttribute(IDLE_LOOP_ATTR), false);

  // A loop that starts while idle is caught.
  const dots = new FakeElement();
  animate(dots, Infinity);
  elements.push(dots);
  listeners.get("animationstart")?.({ target: dots } as unknown as Event);
  assert.equal(dots.hasAttribute(IDLE_LOOP_ATTR), true);

  // Input wakes everything and clears the tags.
  listeners.get("wheel")?.();
  assert.equal("idle" in root.dataset, false);
  assert.equal(spinner.hasAttribute(IDLE_LOOP_ATTR), false);
  assert.equal(dots.hasAttribute(IDLE_LOOP_ATTR), false);
  stop();
});

test("a chat scrolling itself to follow a reply still goes idle (TASK-3863)", async () => {
  const { listeners, root, source } = setup();
  const stop = startIdleAnimationPause(root, 20, source);
  await wait(40);
  listeners.get("scroll")?.();
  assert.equal("idle" in root.dataset, true);
  stop();
});

test("the idle CSS rule pauses only tagged loops, never every element", () => {
  const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /html\[data-idle\]\s+\*/);
  assert.match(css, /html\[data-idle\] \[data-idle-loop\][^{]*\{\s*animation-play-state: paused !important;/);
});

test("the turn status runs no loop while idle; its dot beats with the clock (TASK-3863)", () => {
  const css = readFileSync(new URL("./chat/ComposerTurnStatus.css", import.meta.url), "utf8");
  const idle = css.split("\n").filter((line) => line.startsWith("html[data-idle]")).join("\n");
  assert.match(idle, /\.composer-turn-dot \{ animation: none; \}/);
  assert.match(idle, /\[data-beat\] \.composer-turn-dot \{ opacity/);
  assert.doesNotMatch(idle, /infinite/);
});
