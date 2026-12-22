import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/tasks/board" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

let createRoot: typeof import("react-dom/client").createRoot;
let DndContext: typeof import("@dnd-kit/core").DndContext;
let BoardColumn: typeof import("./BoardColumn").BoardColumn;
let ArchiveAllButton: typeof import("./ArchiveAllControls").ArchiveAllButton;
let ArchivedUndoBar: typeof import("./ArchiveAllControls").ArchivedUndoBar;
let done: import("@/lib/taskBoard").BoardLane;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ DndContext } = await import("@dnd-kit/core"));
  ({ BoardColumn } = await import("./BoardColumn"));
  ({ ArchiveAllButton, ArchivedUndoBar } = await import("./ArchiveAllControls"));
  const { KANBAN_LANES } = await import("@/lib/taskBoard");
  done = KANBAN_LANES.find((lane) => lane.label === "Done")!;
});

test("one reachable lane action retains confirmation, older scope and cancel", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let archives = 0;
  await act(async () => root.render(
    <DndContext>
      <BoardColumn lane={done} items={["shown"]} itemId={(id) => id}
        renderItem={(id) => <p key={id}>{id}</p>} emptyLabel="Nothing here"
        headerAction={<ArchiveAllButton count={3} shown={1} working={false} onConfirm={() => archives++} />}
      />
    </DndContext>,
  ));
  try {
    const action = [...container.querySelectorAll("button")].find((button) => button.textContent === "Archive all");
    assert.ok(action);
    assert.equal(container.querySelectorAll("header button:not([aria-label^='Minimize'])").length, 1);
    assert.ok(action.closest("[data-board-scroll]"), "mobile action follows the chrome inset, not the hidden desktop header");
    const header = action.closest("header")!;
    assert.ok(!header.classList.contains("hidden"), "action header is visible below task-cards");
    assert.ok(action.classList.contains("min-h-11"), "phone target is at least 44 px");
    await act(async () => action.click());
    const dialog = container.querySelector("[role='alertdialog']");
    assert.ok(dialog);
    assert.match(dialog.textContent ?? "", /Archive 3 finished tasks\? Includes 2 older than the time filter/);
    assert.equal(archives, 0);
    const cancel = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!;
    await act(async () => cancel.click());
    assert.ok(container.querySelector("[role='alertdialog']") === null);
    assert.equal(archives, 0, "opening/cancelling must not archive");
    await act(async () => action.click());
    const confirm = [...container.querySelectorAll("button")].find((button) => button.textContent === "Archive 3")!;
    await act(async () => confirm.click());
    assert.equal(archives, 1, "confirmation invokes the existing callback exactly once");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

for (const mode of ["phone", "desktop"] as const) {
  test(`${mode}: rendered card viewport keeps visible collisions and clips offscreen cards`, async () => {
    const { KANBAN_LANES } = await import("@/lib/taskBoard");
    const { boardCollision, CARD_SCROLL_ATTR } = await import("./boardDrop");
    const todo = KANBAN_LANES.find((lane) => lane.id === "todo")!;
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => root.render(
      <DndContext>
        <BoardColumn lane={todo} items={["visible", "clipped"]} itemId={(id) => id}
          renderItem={(id) => <article key={id} data-test-card={id}>{id}</article>}
          emptyLabel="Nothing here" />
      </DndContext>,
    ));
    try {
      const column = container.querySelector("section")!;
      const [outer, inner] = [...column.querySelectorAll(`[${CARD_SCROLL_ATTR}]`)];
      assert.ok(outer && inner, "both responsive viewport ancestors must be marked");
      assert.ok(outer.classList.contains("overflow-y-auto"), "phone chrome scroller");
      assert.ok(inner.classList.contains("task-cards:overflow-y-auto"), "desktop card scroller");
      const rect = (y: number, height: number) => new window.DOMRect(0, y, 280, height) as unknown as DOMRect;
      const viewport = rect(50, 250);
      const full = rect(0, 600);
      const zero = new window.DOMRect() as unknown as DOMRect;
      // Layout geometry supplied explicitly: happy-dom does not lay out Tailwind.
      // display:contents has no client rects, although its bounding rect is zero.
      outer.getBoundingClientRect = () => mode === "desktop" ? zero : viewport;
      outer.getClientRects = () => (mode === "desktop" ? [] : [viewport]) as unknown as DOMRectList;
      inner.getBoundingClientRect = () => mode === "desktop" ? viewport : full;
      inner.getClientRects = () => [mode === "desktop" ? viewport : full] as unknown as DOMRectList;
      const frame = column.querySelector("[data-board-frame]")!;
      frame.getBoundingClientRect = () => full;
      const targets = [
        { id: "col:todo", box: full, node: column, data: { lane: todo } },
        { id: "card:visible", box: rect(100, 80), node: column.querySelector("[data-test-card='visible']")!, data: { lane: todo, cardId: "visible" } },
        { id: "card:clipped", box: rect(350, 80), node: column.querySelector("[data-test-card='clipped']")!, data: { lane: todo, cardId: "clipped" } },
      ];
      const collide = (y: number) => boardCollision({
        active: {}, collisionRect: rect(y, 1), pointerCoordinates: { x: 50, y },
        droppableRects: new Map(targets.map((t) => [t.id, t.box])),
        droppableContainers: targets.map((t) => ({
          id: t.id, key: t.id, disabled: false, data: { current: t.data },
          node: { current: t.node }, rect: { current: t.box },
        })),
      } as unknown as Parameters<typeof boardCollision>[0]).map((c) => c.id);
      assert.deepEqual(collide(120), ["card:visible", "col:todo"]);
      assert.deepEqual(collide(370), ["col:todo"], "cards outside the real viewport must not receive drops");
      assert.ok(column.querySelector(`[${CARD_SCROLL_ATTR}]`) === outer, "phone chrome still selects the outer scroller");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
}

test("TASK-2922: any column minimizes to a rail and reopens; empty To do starts minimized", async () => {
  const { KANBAN_LANES } = await import("@/lib/taskBoard");
  const { useBoardColumns } = await import("./useBoardColumns");
  const lane = (id: string) => KANBAN_LANES.find((l) => l.id === id)!;
  useBoardColumns.setState({ minimized: {} });
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (id: string, items: string[]) => act(async () => root.render(
    <DndContext>
      <BoardColumn lane={lane(id)} items={items} itemId={(x) => x} renderItem={(x) => <p key={x}>{x}</p>}
        emptyLabel="Nothing here" rail={<i data-rail-stat />} />
    </DndContext>,
  ));
  const section = () => container.querySelector("section")!;
  const button = (name: RegExp) => [...container.querySelectorAll("button")].find((b) => name.test(b.getAttribute("aria-label") ?? ""));
  try {
    await render("todo", []);
    assert.ok(section().hasAttribute("data-collapsed"), "empty To do starts minimized");
    await act(async () => button(/^Open To do, 0 tasks$/)!.click());
    assert.ok(!section().hasAttribute("data-collapsed"));
    assert.equal(useBoardColumns.getState().minimized.todo, false, "opening is remembered");

    await render("doing", ["a", "b"]);
    assert.ok(!section().hasAttribute("data-collapsed"), "a column with cards starts open");
    await act(async () => button(/^Minimize Doing$/)!.click());
    assert.ok(section().hasAttribute("data-collapsed"));
    assert.equal(useBoardColumns.getState().minimized.doing, true);
    assert.ok(button(/^Open Doing, 2 tasks$/)?.querySelector("[data-rail-stat]"), "the rail shows its count and stats");
    assert.ok(section().textContent?.includes("2"));
  } finally {
    await act(async () => root.unmount());
    useBoardColumns.setState({ minimized: {} });
  }
});

test("opening a minimized column scrolls the strip just far enough to show it", async () => {
  const { KANBAN_LANES } = await import("@/lib/taskBoard");
  const { useBoardColumns } = await import("./useBoardColumns");
  const todo = KANBAN_LANES.find((l) => l.id === "todo")!;
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (items: string[]) => act(async () => root.render(
    <DndContext>
      <div data-strip>
        <BoardColumn lane={todo} items={items} itemId={(x) => x} renderItem={(x) => <p key={x}>{x}</p>} emptyLabel="Nothing here" />
      </div>
    </DndContext>,
  ));
  const scrolls: number[] = [];
  // happy-dom does no layout: the strip shows x 100..700, and the column takes
  // `openAt` only once it is open, so measuring the rail would fail here.
  const open = async (openAt: { x: number; width: number }, viewWidth = 600) => {
    await act(async () => useBoardColumns.setState({ minimized: { todo: true } }));
    const strip = container.querySelector<HTMLElement>("[data-strip]")!;
    const section = container.querySelector("section")!;
    const rect = (x: number, width: number) => new window.DOMRect(x, 0, width, 400) as unknown as DOMRect;
    strip.getBoundingClientRect = () => rect(100, viewWidth);
    section.getBoundingClientRect = () => section.hasAttribute("data-collapsed") ? rect(openAt.x, 48) : rect(openAt.x, openAt.width);
    strip.scrollBy = ((options: ScrollToOptions) => { scrolls.push(options.left!); }) as typeof strip.scrollBy;
    scrolls.length = 0;
    await act(async () => container.querySelector<HTMLButtonElement>("button[aria-label^='Open To do']")!.click());
    return [...scrolls];
  };
  try {
    await render(["a"]);
    assert.deepEqual(await open({ x: 652, width: 264 }), [216], "cut off on the right");
    assert.deepEqual(await open({ x: 60, width: 264 }), [-40], "cut off on the left");
    assert.deepEqual(await open({ x: 300, width: 264 }), [], "already in view");
    assert.deepEqual(await open({ x: 150, width: 264 }, 200), [50], "wider than the strip: its left edge");

    await act(async () => useBoardColumns.setState({ minimized: {} }));
    await render([]);
    const section = container.querySelector("section")!;
    assert.ok(section.hasAttribute("data-collapsed"));
    section.getBoundingClientRect = () => new window.DOMRect(652, 0, 264, 400) as unknown as DOMRect;
    scrolls.length = 0;
    await render(["a"]);
    assert.ok(!section.hasAttribute("data-collapsed"), "opens by itself when a card arrives");
    assert.deepEqual(scrolls, [], "without moving the board");
  } finally {
    await act(async () => root.unmount());
    useBoardColumns.setState({ minimized: {} });
  }
});

test("archive in flight stays disabled and Undo retains its existing callback", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let archives = 0;
  let undos = 0;
  await act(async () => root.render(<>
    <ArchiveAllButton count={2} shown={2} working onConfirm={() => archives++} />
    <ArchivedUndoBar count={2} working={false} onUndo={() => undos++} onDismiss={() => {}} />
  </>));
  try {
    const buttons = [...container.querySelectorAll("button")];
    const archive = buttons.find((button) => button.textContent === "Archive all")!;
    assert.ok(archive.disabled);
    await act(async () => archive.click());
    assert.equal(archives, 0);
    const undo = buttons.find((button) => button.textContent === "Undo")!;
    await act(async () => undo.click());
    assert.equal(undos, 1);
  } finally {
    await act(async () => root.unmount());
  }
});
