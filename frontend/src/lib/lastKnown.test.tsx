/** TASK-4753: a page starts in the arrangement it had last time, and holds the place of what it can't show yet. */
import { mountTest } from "./testing/mountTest";
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { clearLastKnown, keptQuery, readLastKnown, saveLastKnown, useHeldPlace, useLastKnown } from "./lastKnown";
import { useAppStore } from "./useAppStore";

const box = { width: 400, height: 120 };
let resized: (() => void) | null = null;
Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
  constructor(run: () => void) { resized = run; }
  observe() { resized?.(); }
  disconnect() { resized = null; }
} });
Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", { configurable: true, value: () => ({ ...box }) });

beforeEach(() => {
  localStorage.clear();
  Object.assign(box, { width: 400, height: 120 });
  useAppStore.setState({ selectedUser: "ann" });
});

test("a value is what it was last time until the current one is known, and one person never sees another's", async () => {
  const Value = ({ now }: { now?: string }) => <p>{useLastKnown("choice", now) ?? "unknown"}</p>;
  const first = await mountTest(<Value />);
  assert.equal(first.host.textContent, "unknown");
  await first.rerender(<Value now="two columns" />);
  await first.unmount();

  const again = await mountTest(<Value />);
  assert.equal(again.host.textContent, "two columns");
  await again.rerender(<Value now="one column" />);
  assert.equal(again.host.textContent, "one column");

  useAppStore.setState({ selectedUser: "ben" });
  assert.equal((await mountTest(<Value />)).host.textContent, "unknown");
});

test("signing out forgets everyone's, and nothing else", () => {
  saveLastKnown("ann", "choice", 1);
  saveLastKnown("ben", "choice", 2);
  localStorage.setItem("something-else", "kept");
  clearLastKnown();
  assert.equal(readLastKnown("ann", "choice"), undefined);
  assert.equal(readLastKnown("ben", "choice"), undefined);
  assert.equal(localStorage.getItem("something-else"), "kept");
});

test("an old list shows while it's being read, never after the read failed", () => {
  assert.deepEqual(keptQuery({ data: ["old"], dataUpdatedAt: 0, isError: false }), { data: ["old"], loaded: false });
  assert.deepEqual(keptQuery({ data: ["old"], dataUpdatedAt: 0, isError: true }), { data: undefined, loaded: false });
  assert.deepEqual(keptQuery({ data: ["new"], dataUpdatedAt: 5, isError: true }), { data: ["new"], loaded: true });
});

test("a section keeps the height it had at this width until it is read, and none once it had nothing", async () => {
  const Section = ({ ready, present }: { ready: boolean; present: boolean }) => {
    const [ref, held] = useHeldPlace<HTMLDivElement>("section", { ready, present });
    return <div ref={ref} data-held={held} />;
  };
  const at = (host: HTMLElement) => {
    const { style, dataset } = host.firstElementChild as HTMLElement;
    return [dataset.held, style.minHeight];
  };
  const first = await mountTest(<Section ready={false} present={false} />);
  assert.deepEqual(at(first.host), ["false", ""], "nothing to go by on the first visit");
  await first.rerender(<Section ready present />);
  Object.assign(box, { width: 900, height: 60 });
  resized!();
  await first.unmount();

  const wide = await mountTest(<Section ready={false} present={false} />);
  assert.deepEqual(at(wide.host), ["true", "60px"]);
  await wide.unmount();
  Object.assign(box, { width: 410 });
  const narrow = await mountTest(<Section ready={false} present={false} />);
  assert.deepEqual(at(narrow.host), ["true", "120px"]);

  await narrow.rerender(<Section ready present={false} />);
  assert.deepEqual(at(narrow.host), ["false", ""]);
  await narrow.unmount();
  assert.deepEqual(at((await mountTest(<Section ready={false} present={false} />)).host), ["false", ""]);
});
