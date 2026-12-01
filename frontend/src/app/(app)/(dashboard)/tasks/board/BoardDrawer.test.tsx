import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DndContext } from "@dnd-kit/core";
import { BACKLOG_LANE } from "@/lib/taskBoard";
import { BoardDrawer } from "./BoardDrawer";

test("Backlog exposes the older count and Show all while collapsed", () => {
  const html = renderToStaticMarkup(
    <DndContext>
      <BoardDrawer
        lane={BACKLOG_LANE}
        hint={{ shut: "Not focused", open: "Drag up to focus" }}
        items={[]}
        older={3}
        onShowOlder={() => {}}
        emptyLabel="Nothing waiting"
        renderItem={() => null}
      />
    </DndContext>,
  );
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /hidden=""/);
  assert.match(html, /3 older.*Show all/);
  assert.ok(html.indexOf("3 older") > html.indexOf('hidden=""'), "Show all must be outside the collapsed body");
});

test("an open filling drawer marks itself for the column and grows; a plain one stays half height", async () => {
  const { Window } = await import("happy-dom");
  const { act } = await import("react");
  const window = new Window();
  let pager = false;
  const mediaListeners = new Set<() => void>();
  Object.defineProperty(window, "matchMedia", { value: () => ({
    matches: pager,
    addEventListener: (_type: string, fn: () => void) => mediaListeners.add(fn),
    removeEventListener: (_type: string, fn: () => void) => mediaListeners.delete(fn),
  }) });
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window },
    document: { configurable: true, value: window.document },
    navigator: { configurable: true, value: window.navigator },
    HTMLElement: { configurable: true, value: window.HTMLElement },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const drawer = (fill: boolean) => (
    <DndContext>
      <BoardDrawer
        lane={BACKLOG_LANE}
        hint={{ shut: "Not focused", open: "Focus or drag up" }}
        items={["a"]}
        emptyLabel="Nothing waiting"
        fill={fill}
        controls={<p>sort bar</p>}
        renderItem={(item, inSheet) => <p key={item} data-test-row="" data-test-draggable={!inSheet}>{item}</p>}
      />
    </DndContext>
  );
  try {
    await act(async () => root.render(drawer(true)));
    const shell = host.firstElementChild as HTMLElement;
    assert.equal(shell.hasAttribute("data-drawer-fill"), false, "shut: no fill");
    assert.doesNotMatch(host.textContent ?? "", /sort bar/);
    await act(async () => host.querySelector("button")!.click());
    assert.equal(shell.hasAttribute("data-drawer-fill"), true);
    assert.match(shell.className, /flex-1/);
    assert.doesNotMatch(shell.className, /max-h-\[50%\]/);
    assert.match(host.textContent ?? "", /sort bar/);
    await act(async () => root.render(drawer(false)));
    assert.equal(shell.hasAttribute("data-drawer-fill"), false);
    assert.match(shell.className, /max-h-\[50%\]/);
    // At phone width the same rows move to one body portal, not a second
    // nested list. Resizing back restores the desktop drop zone.
    await act(async () => {
      pager = true;
      mediaListeners.forEach((notify) => notify());
      root.render(drawer(true));
    });
    const sheet = document.querySelector('[role="dialog"]')!;
    assert.equal(host.contains(sheet), false);
    assert.equal(shell.hasAttribute("data-drawer-fill"), false);
    assert.equal(host.querySelectorAll("[data-test-row]").length, 0);
    assert.equal(document.querySelectorAll("[data-test-row]").length, 1);
    assert.equal(sheet.querySelector("[data-test-row]")?.getAttribute("data-test-draggable"), "false");
    assert.ok(sheet.parentElement?.parentElement === document.body);
    await act(async () => {
      pager = false;
      mediaListeners.forEach((notify) => notify());
    });
    assert.ok(document.querySelector('[role="dialog"]') === null);
    assert.equal(shell.hasAttribute("data-drawer-fill"), true);
    assert.equal(host.querySelectorAll("[data-test-row]").length, 1);
    assert.equal(host.querySelector("[data-test-row]")?.getAttribute("data-test-draggable"), "true");
    await act(async () => host.querySelector("button")!.click());
    const trigger = host.querySelector("button")!;
    trigger.focus();
    await act(async () => {
      pager = true;
      mediaListeners.forEach((notify) => notify());
      trigger.click();
    });
    await act(async () => window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })));
    assert.ok(document.querySelector('[role="dialog"]') === null);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.ok(document.activeElement === trigger);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await window.happyDOM.close();
  }
});
