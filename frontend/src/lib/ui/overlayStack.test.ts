import { strict as assert } from "node:assert";
import { test } from "node:test";
import { closeTopOverlay, consumeSelectEscape, pushOverlayEscape } from "./overlayStack";

function key(target: EventTarget, name: string): Event {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key: name });
  target.dispatchEvent(event);
  return event;
}

test("Escape closes only the topmost overlay, then the next", () => {
  const target = new EventTarget();
  const closed: string[] = [];
  const popBottom = pushOverlayEscape(target, () => closed.push("bottom"));
  const popTop = pushOverlayEscape(target, () => closed.push("top"));
  key(target, "Escape");
  assert.deepEqual(closed, ["top"]);
  popTop();
  key(target, "Escape");
  assert.deepEqual(closed, ["top", "bottom"]);
  popBottom();
  key(target, "Escape");
  assert.deepEqual(closed, ["top", "bottom"]);
});

test("the phone's Back closes one overlay at a time, then reports nothing to close", () => {
  const page = new EventTarget(), pip = new EventTarget();
  const closed: string[] = [];
  const popDialog = pushOverlayEscape(page, () => closed.push("dialog"), { modal: true });
  const popMenu = pushOverlayEscape(page, () => closed.push("menu"));
  const popPip = pushOverlayEscape(pip, () => closed.push("pip"));
  assert.equal(closeTopOverlay(page), true);
  popMenu();
  assert.equal(closeTopOverlay(page), true);
  popDialog();
  assert.deepEqual(closed, ["menu", "dialog"]);
  assert.equal(closeTopOverlay(page), false, "nothing open: the app goes back a page");
  popPip();
});

test("Escape already handled by a control leaves the overlay open", () => {
  const target = new EventTarget();
  const closed: string[] = [];
  target.addEventListener("keydown", (event) => event.preventDefault());
  const pop = pushOverlayEscape(target, () => closed.push("overlay"));
  key(target, "Escape");
  key(target, "Enter");
  assert.deepEqual(closed, []);
  pop();
});

test("a Select inside an overlay: open consumes Escape, closed lets the overlay close", () => {
  const target = new EventTarget();
  const closed: string[] = [];
  let selectOpen = true;
  // The focused Select's keydown handler runs before the overlay's bubble listener.
  target.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key === "Escape" && consumeSelectEscape(event, selectOpen)) selectOpen = false;
  });
  const pop = pushOverlayEscape(target, () => closed.push("overlay"));
  key(target, "Escape");
  assert.deepEqual(closed, [], "first Escape only closes the open dropdown");
  assert.equal(selectOpen, false);
  key(target, "Escape");
  assert.deepEqual(closed, ["overlay"], "second Escape with the Select closed but focused closes the overlay");
  pop();
});

test("covering overlays are counted and announced; each window gets its own Escape listener", async () => {
  const { openModalOverlays, subscribeModalOverlays } = await import("./overlayStack");
  const seen: number[] = [];
  const off = subscribeModalOverlays(() => seen.push(openModalOverlays()));
  const page = new EventTarget(), pip = new EventTarget();
  const closed: string[] = [];
  const popMenu = pushOverlayEscape(page, () => closed.push("menu"));
  const popDialog = pushOverlayEscape(pip, () => closed.push("dialog"), { modal: true });
  assert.equal(openModalOverlays(), 1);
  key(pip, "Escape");
  assert.deepEqual(closed, ["dialog"]);
  popDialog();
  popDialog();
  assert.equal(openModalOverlays(), 0);
  assert.deepEqual(seen, [1, 0]);
  key(pip, "Escape");
  assert.deepEqual(closed, ["dialog"], "pip listener detached with its last overlay");
  key(page, "Escape");
  assert.deepEqual(closed, ["dialog", "menu"]);
  popMenu();
  off();
});

for (const order of ["page first", "pip first"] as const) {
  test(`Escape in one window closes only that window's topmost overlay (${order})`, () => {
    const page = new EventTarget(), pip = new EventTarget();
    const closed: string[] = [];
    const pops: (() => void)[] = [];
    const openPage = () => {
      pops.push(pushOverlayEscape(page, () => closed.push("page-bottom")));
      pops.push(pushOverlayEscape(page, () => closed.push("page-top")));
    };
    const openPip = () => {
      pops.push(pushOverlayEscape(pip, () => closed.push("pip-bottom")));
      pops.push(pushOverlayEscape(pip, () => closed.push("pip-top")));
    };
    if (order === "page first") { openPage(); openPip(); } else { openPip(); openPage(); }
    key(page, "Escape");
    assert.deepEqual(closed, ["page-top"]);
    key(pip, "Escape");
    assert.deepEqual(closed, ["page-top", "pip-top"]);
    for (const pop of pops) pop();
  });
}

test("Escape in a window with no overlay of its own closes nothing elsewhere", () => {
  const page = new EventTarget(), pip = new EventTarget();
  const closed: string[] = [];
  const popPip = pushOverlayEscape(pip, () => closed.push("pip"));
  const popPage = pushOverlayEscape(page, () => closed.push("page"));
  popPage();
  key(page, "Escape");
  assert.deepEqual(closed, []);
  popPip();
});
