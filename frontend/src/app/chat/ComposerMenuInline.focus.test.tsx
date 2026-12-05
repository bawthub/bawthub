import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import React, { act, useRef, useState } from "react";
import { Window } from "happy-dom";
import type { ComposerMenuSectionId } from "./ComposerMenuSections";

const window = new Window({ url: "http://localhost/chat", width: 1280, height: 800 });
class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  Event: { configurable: true, value: window.Event },
  FocusEvent: { configurable: true, value: window.FocusEvent },
  ResizeObserver: { configurable: true, value: NoopResizeObserver },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

let createRoot: typeof import("react-dom/client").createRoot;
let Panel: typeof import("./AnchoredChatActionsPanel").default;
let useHold: typeof import("./AnchoredChatActionsPanel").useHoldMenuLayout;
let Layout: typeof import("./ComposerMenuPanels").ComposerMenuLayout;
let Switch: typeof import("./ComposerMenuSections").MenuSwitchRow;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ default: Panel, useHoldMenuLayout: useHold } = await import("./AnchoredChatActionsPanel"));
  ({ ComposerMenuLayout: Layout } = await import("./ComposerMenuPanels"));
  ({ MenuSwitchRow: Switch } = await import("./ComposerMenuSections"));
});

/** Like the Add model dialog: owned by the layout branch it opened from. */
function Editor() {
  const [open, setOpen] = useState(false);
  useHold(open);
  return open
    ? <><input aria-label="draft" /><button type="button" onClick={() => setOpen(false)}>Done</button></>
    : <button type="button" onClick={() => setOpen(true)}>Add model</button>;
}

/** A menu like the composer's: one tab row at every width; each layout owns its controls. */
function Menu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [section, setSection] = useState<ComposerMenuSectionId>("main");
  const setRef = (el: HTMLButtonElement | null) => {
    trigger.current = el;
    if (el) el.getBoundingClientRect = () => ({ left: 1200, right: 1236, top: 740, bottom: 776, width: 36, height: 36, x: 1200, y: 740, toJSON() {} }) as DOMRect;
  };
  return <>
    <button ref={setRef} type="button">Menu</button>
    <Panel triggerRef={trigger} maxColumns={3}>
      {(columns) => (
        <Layout key={columns > 1 ? "wide" : "narrow"} header={null} actions={<button type="button">New chat</button>}
          sections={["main", "voice"]} section={section} onSection={setSection}
          renderSection={(id) => <>
            {id === "main" && <>
              {columns > 1 ? <><button type="button">Model list</button><Editor /></> : <button type="button">Model</button>}
              <Switch icon={() => null} label="Debug logging" checked={false} onChange={() => {}} />
            </>}
            {id === "voice" && <>
              <button type="button" disabled>Loading</button>
              <button type="button" aria-label={`voice toggle ${columns > 1 ? "wide" : "narrow"}`}>toggle</button>
            </>}
          </>} />
      )}
    </Panel>
  </>;
}

async function resize(width: number) {
  await act(async () => {
    window.happyDOM.setViewport({ width, height: 800 });
    window.dispatchEvent(new window.Event("resize"));
  });
}

const panel = () => document.querySelector<HTMLElement>("[data-composer-actions-panel]")!;
const active = () => document.activeElement as HTMLElement | null;
/** A section's switcher: a rail button (wide) or the ViewTabs tab inside its section wrapper (narrow). */
const tab = (id: string) => panel().querySelector<HTMLButtonElement>(`button[data-menu-section='${id}'], [data-menu-section='${id}'] [role='tab']`)!;
const sectionOf = (el: Element | null) => el?.closest<HTMLElement>("[data-menu-section]")?.dataset.menuSection;

test("sections: one tab row at every width; opened sections stay mounted, one shown", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await resize(1280);
  await act(async () => root.render(<Menu />));
  assert.equal(panel().dataset.menuColumns, "3");
  assert.equal(panel().querySelector("[role='tablist']")!.getAttribute("aria-label"), "Chat settings");
  assert.equal(tab("main").getAttribute("aria-selected"), "true");
  assert.equal(panel().querySelectorAll("[data-menu-section-block]").length, 1, "only the opened section is mounted");
  await act(async () => tab("voice").click());
  const blocks = [...panel().querySelectorAll<HTMLElement>("[data-menu-section-block]")];
  assert.equal(blocks.length, 2, "opened sections stay mounted, so switching back never refetches");
  assert.deepEqual(blocks.filter((b) => !b.hidden).map((b) => b.dataset.menuSectionBlock), ["voice"]);
  assert.equal(panel().querySelectorAll("[role='tabpanel']").length, 1);
  assert.equal(document.getElementById(tab("voice").getAttribute("aria-controls")!)?.getAttribute("role"), "tabpanel",
    "the selected tab names the shown panel");

  await resize(600);
  assert.equal(panel().dataset.menuColumns, "1");
  assert.equal(tab("voice").getAttribute("aria-selected"), "true", "the section survives the layout change");
  await act(async () => root.unmount());
  container.remove();
});

test("switching between wide and narrow keeps keyboard focus in the section", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await resize(1280);
  await act(async () => root.render(<Menu />));
  await act(async () => tab("voice").click());
  const wideToggle = panel().querySelector<HTMLButtonElement>("[aria-label='voice toggle wide']")!;
  await act(async () => wideToggle.focus());

  // The wide control is gone; its section's tab takes focus.
  await resize(600);
  assert.equal(panel().dataset.menuColumns, "1");
  assert.equal(sectionOf(active()), "voice");

  // A focused tab keeps focus by name across the change.
  await act(async () => tab("voice").focus());
  await resize(1280);
  assert.equal(sectionOf(active()), "voice");

  // A switch named by its <label> keeps focus across the change too.
  await act(async () => tab("main").click());
  const sw = () => panel().querySelector<HTMLButtonElement>("[role='switch']")!;
  await act(async () => sw().focus());
  await resize(600);
  assert.ok(active() === sw(), "focus stays on the same switch");
  await act(async () => root.unmount());
  container.remove();
});

test("an open nested editor keeps the menu layout across a resize", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await resize(1280);
  await act(async () => root.render(<Menu />));
  assert.equal(panel().dataset.menuColumns, "3");
  await act(async () => [...panel().querySelectorAll("button")].find((b) => b.textContent === "Add model")!.click());
  const draft = panel().querySelector<HTMLInputElement>("[aria-label='draft']")!;
  draft.value = "my draft";

  await resize(600);
  assert.equal(panel().dataset.menuColumns, "3", "layout held while the editor is open");
  assert.ok(draft.isConnected && draft.value === "my draft", "editor and its draft survive");
  assert.equal(panel().style.width, "560px", "position still clamps to the window");

  // Closing the editor releases the hold; the menu then fits the window.
  await act(async () => [...panel().querySelectorAll("button")].find((b) => b.textContent === "Done")!.click());
  assert.equal(panel().dataset.menuColumns, "1");
  await act(async () => root.unmount());
  container.remove();
});

test("leaving a live section (Voice) unmounts it, so its previews and scans stop", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const log: string[] = [];
  function Live() {
    React.useEffect(() => { log.push("start"); return () => { log.push("stop"); }; }, []);
    return <button type="button">Preview</button>;
  }
  function Host() {
    const [section, setSection] = useState<ComposerMenuSectionId>("voice");
    return <div data-composer-actions-panel>
      <Layout header={null} actions={null} sections={["voice", "main"]} section={section} onSection={setSection}
        unmountWhenHidden={["voice"]}
        renderSection={(id) => id === "voice" ? <Live /> : <button type="button">Chat</button>} />
    </div>;
  }
  await act(async () => root.render(<Host />));
  assert.deepEqual(log, ["start"]);
  await act(async () => tab("main").click());
  assert.deepEqual(log, ["start", "stop"], "leaving Voice stops its effects");
  assert.ok(panel().querySelector("[data-menu-section-block='voice']") === null, "Voice is unmounted");
  await act(async () => tab("voice").click());
  assert.deepEqual(log, ["start", "stop", "start"]);
  assert.ok(panel().querySelector("[data-menu-section-block='main']"), "Chat stays mounted, hidden");
  await act(async () => root.unmount());
  container.remove();
});

test("one view: no tab row, and the footer sits after the section", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(<div data-composer-actions-panel>
    <Layout header={null} actions={null} sections={["main"]} section="main" onSection={() => {}}
      footer={<div data-footer="">Refresh</div>}
      renderSection={() => <button type="button">More settings</button>} />
  </div>));
  assert.ok(panel().querySelector("[role='tablist']") === null, "a single view needs no tabs");
  assert.ok(panel().querySelector("[role='tabpanel']") === null);
  assert.equal(panel().lastElementChild?.getAttribute("data-footer"), "", "the footer is last");
  await act(async () => root.unmount());
  container.remove();
});
