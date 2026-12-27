import assert from "node:assert/strict";
import test, { before } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/tools/bots" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let SaveBar: typeof import("./SaveBar");
let ConfirmHost: typeof import("./confirmAction").ConfirmHost;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  SaveBar = await import("./SaveBar");
  ({ ConfirmHost } = await import("./confirmAction"));
  ({ createRoot } = await import("react-dom/client"));
});

function Field({ name, onSave }: { name: string; onSave: (value: string) => Promise<boolean | "refused" | void> }) {
  const [saved, setSaved] = useState("a");
  const [draft, setDraft] = useState("a");
  SaveBar.useSaveSection({
    dirty: draft !== saved,
    save: async () => { const ok = await onSave(draft); if (ok !== false && ok !== "refused") setSaved(draft); return ok; },
    discard: () => setDraft(saved),
  });
  return <><button type="button" data-field={name} data-value={draft} onClick={() => setDraft(`${draft}!`)}>{name}</button>
    <button type="button" data-undo={name} onClick={() => setDraft(saved)}>undo</button></>;
}

function Switcher() {
  const { confirmLeave } = SaveBar.useUnsavedChanges();
  return <button type="button" data-switch onClick={() => void confirmLeave()}>switch</button>;
}

async function mount(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<>{node}<ConfirmHost /></>));
  const q = (selector: string) => host.querySelector(selector) as unknown as HTMLElement | null;
  const button = (label: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === label) as unknown as HTMLElement | undefined;
  const click = async (el: HTMLElement | null | undefined) => { await act(async () => { el!.click(); }); };
  return { host, root, q, button, click, value: (name: string) => q(`[data-field="${name}"]`)?.getAttribute("data-value") };
}

test("TASK-3230: one bar for every dirty section; Save writes them all", async () => {
  const saved: string[] = [];
  const page = await mount(<SaveBar.SaveBarScope>
    <Field name="one" onSave={async (v) => { saved.push(`one=${v}`); }} />
    <Field name="two" onSave={async (v) => { saved.push(`two=${v}`); }} />
  </SaveBar.SaveBarScope>);
  assert.equal(page.q('[data-testid="page-save-bar"]') === null, true);
  await page.click(page.q('[data-field="one"]'));
  await page.click(page.q('[data-field="two"]'));
  assert.equal(page.host.querySelectorAll('[data-testid="page-save-bar"]').length, 1);
  await page.click(page.button("Save"));
  assert.deepEqual(saved, ["one=a!", "two=a!"]);
  assert.equal(page.q('[data-testid="page-save-bar"]') === null, true);
  await act(async () => page.root.unmount());
});

test("TASK-3230: a failed save keeps the edits and the bar", async () => {
  const page = await mount(<SaveBar.SaveBarScope><Field name="one" onSave={async () => false} /></SaveBar.SaveBarScope>);
  await page.click(page.q('[data-field="one"]'));
  await page.click(page.button("Save"));
  assert.match(page.q('[role="alert"]')?.textContent ?? "", /didn't save/);
  assert.equal(page.value("one"), "a!");
  await act(async () => page.root.unmount());
});

test("TASK-4152: undoing the edits by hand clears a failed save's message", async () => {
  const page = await mount(<SaveBar.SaveBarScope><Field name="one" onSave={async () => false} /></SaveBar.SaveBarScope>);
  await page.click(page.q('[data-field="one"]'));
  await page.click(page.button("Save"));
  await page.click(page.q('[data-field="one"]'));
  assert.match(page.q('[role="alert"]')?.textContent ?? "", /didn't save/, "it stays while edits remain");
  await page.click(page.q('[data-undo="one"]'));
  await page.click(page.q('[data-field="one"]'));
  assert.ok(page.q('[data-testid="page-save-bar"]'));
  assert.equal(page.q('[role="alert"]') === null, true);
  await act(async () => page.root.unmount());
});

test("TASK-4152: a save the section refused to send is not a failed save", async () => {
  const page = await mount(<SaveBar.SaveBarScope><Field name="one" onSave={async () => "refused"} /></SaveBar.SaveBarScope>);
  await page.click(page.q('[data-field="one"]'));
  await page.click(page.button("Save"));
  assert.equal(page.value("one"), "a!");
  assert.ok(page.q('[data-testid="page-save-bar"]'), "the edits stay");
  assert.equal(page.q('[role="alert"]') === null, true);
  await act(async () => page.root.unmount());
});

test("TASK-3230: Discard reverts all sections; an inner scope joins the outer bar", async () => {
  const page = await mount(<SaveBar.SaveBarScope>
    <Field name="one" onSave={async () => undefined} />
    <SaveBar.SaveBarScope><Field name="two" onSave={async () => undefined} /></SaveBar.SaveBarScope>
  </SaveBar.SaveBarScope>);
  await page.click(page.q('[data-field="one"]'));
  await page.click(page.q('[data-field="two"]'));
  assert.equal(page.host.querySelectorAll('[data-testid="page-save-bar"]').length, 1);
  await page.click(page.button("Discard"));
  assert.equal(page.value("one"), "a");
  assert.equal(page.value("two"), "a");
  assert.equal(page.q('[data-testid="page-save-bar"]') === null, true);
  await act(async () => page.root.unmount());
});

test("TASK-3230: switching records asks only when there are unsaved edits", async () => {
  const dialogs = () => document.querySelectorAll('[role="dialog"]').length;
  const answer = (label: string) => page.click([...document.querySelectorAll("button")].find((el) => el.textContent === label));
  const page = await mount(<SaveBar.SaveBarScope><Field name="one" onSave={async () => undefined} /><Switcher /></SaveBar.SaveBarScope>);
  await page.click(page.q("[data-switch]"));
  assert.equal(dialogs(), 0);
  await page.click(page.q('[data-field="one"]'));
  await page.click(page.q("[data-switch]"));
  await page.click(page.q("[data-switch]"));
  assert.equal(dialogs(), 1);
  await answer("Stay");
  assert.equal(dialogs(), 0, "asking twice is still one question");
  assert.equal(page.value("one"), "a!");
  await page.click(page.q("[data-switch]"));
  await answer("Leave");
  assert.equal(page.value("one"), "a");
  await act(async () => page.root.unmount());
});

test("TASK-3711: an own scope (a dialog) keeps its edits on its own bar, not the page's", async () => {
  const page = await mount(<SaveBar.SaveBarScope>
    <Field name="page" onSave={async () => {}} />
    <div data-dialog><SaveBar.SaveBarScope own><Field name="dialog" onSave={async () => {}} /></SaveBar.SaveBarScope></div>
  </SaveBar.SaveBarScope>);
  await page.click(page.q('[data-field="dialog"]'));
  const bars = page.host.querySelectorAll('[data-testid="page-save-bar"]');
  assert.equal(bars.length, 1);
  assert.ok(page.q("[data-dialog]")?.contains(bars[0] as unknown as Node), "the bar is inside the dialog");
  await act(async () => page.root.unmount());
});

test("TASK-4302: an editor with its own Save asks before leaving but shows no bar", async () => {
  function OwnSave() {
    const [draft, setDraft] = useState("a");
    SaveBar.useSaveSection({ dirty: draft !== "a", discard: () => setDraft("a") });
    return <button type="button" data-field="own" data-value={draft} onClick={() => setDraft("a!")}>own</button>;
  }
  const page = await mount(<SaveBar.SaveBarScope>
    <OwnSave /><Field name="page" onSave={async () => undefined} /><Switcher />
  </SaveBar.SaveBarScope>);
  const answer = (label: string) => page.click([...document.querySelectorAll('[role="dialog"] button')]
    .find((el) => el.textContent === label) as HTMLElement | undefined);
  await page.click(page.q('[data-field="own"]'));
  assert.equal(page.q('[data-testid="page-save-bar"]') === null, true);
  await page.click(page.q('[data-field="page"]'));
  await page.click(page.button("Discard"));
  assert.equal(page.value("page"), "a");
  assert.equal(page.value("own"), "a!", "the bar's Discard leaves it alone");
  await page.click(page.q("[data-switch]"));
  await answer("Leave");
  assert.equal(page.value("own"), "a");
  await act(async () => page.root.unmount());
});

test("TASK-4324: closing an edited dialog asks once, and an untouched one just closes", async () => {
  function Editor() {
    const [open, setOpen] = useState(true);
    return open ? <Inside close={() => setOpen(false)} /> : <p data-closed />;
  }
  function Inside({ close }: { close: () => void }) {
    const [draft, setDraft] = useState("");
    const ask = SaveBar.useCloseEditor(!!draft, close);
    return <><button type="button" onClick={() => setDraft("x")}>type</button><button type="button" onClick={ask}>close</button></>;
  }
  const untouched = await mount(<Editor />);
  await untouched.click(untouched.button("close"));
  assert.ok(untouched.q("[data-closed]"));
  await act(async () => untouched.root.unmount());

  const page = await mount(<SaveBar.SaveBarScope><Editor /></SaveBar.SaveBarScope>);
  const dialogs = () => [...document.querySelectorAll('[role="dialog"]')];
  const answer = (label: string) => page.click([...document.querySelectorAll('[role="dialog"] button')]
    .find((el) => el.textContent === label) as HTMLElement | undefined);
  await page.click(page.button("type"));
  await page.click(page.button("close"));
  await page.click(page.button("close"));
  assert.equal(dialogs().length, 1, "one question, however often it is pressed");
  await answer("Keep editing");
  assert.ok(!page.q("[data-closed]"));
  await page.click(page.button("close"));
  await answer("Discard");
  assert.ok(page.q("[data-closed]"));
  await act(async () => page.root.unmount());
});
