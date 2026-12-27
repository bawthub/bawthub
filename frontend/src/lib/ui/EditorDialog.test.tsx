/** TASK-3933: a form body must never pick up the paragraph reading cap, which squeezed every field on desktop. */
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { NavigationGuards } from "@/lib/navigationGuard";
import { EditorDialog, type EditorDialogSize } from "./EditorDialog";
import { PopupShell } from "./PopupShell";

async function panelFor(size: EditorDialogSize) {
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => {
    root.render(<EditorDialog label="Edit" size={size} onClose={() => {}} header="Edit"><textarea /></EditorDialog>);
  });
  const panel = win.document.querySelector("[data-popup-panel]");
  assert.ok(panel, `${size} dialog rendered`);
  const result = { className: panel.className, capped: !!panel.querySelector("textarea")?.closest("[data-popup-prose]") };
  await act(async () => { root.unmount(); });
  host.remove();
  return result;
}

test("no dialog size applies the paragraph width cap to its fields", async () => {
  for (const size of ["editor", "form", "compact"] as const) {
    assert.equal((await panelFor(size)).capped, false, size);
  }
});

test("a form has a definite desktop width; a compact dialog sizes to its content", async () => {
  assert.match((await panelFor("form")).className, /(^| )sm:w-\[42rem\]( |$)/);
  assert.doesNotMatch((await panelFor("compact")).className, /sm:w-/);
});

/** TASK-4310: Back closes the edit window, as Escape does, and keeps the page under it. */
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const step = async (run: () => void) => { await act(async () => run()); await settle(); };
const back = () => step(() => win.history.back());
const forward = () => step(() => win.history.forward());
const escape = () => step(() => { win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" })); });
const at = () => win.location.pathname + win.location.search;
const index = () => (win.history.state as unknown as { idx: number }).idx;
const windows = () => [...win.document.querySelectorAll("[data-popup-panel]")].map((panel) => panel.getAttribute("aria-label"));

type Editing = { dirty?: boolean; saving?: boolean };
let go: NavigateFunction;
let edit: (editing: Editing | null) => void;
let routed: string;

/** A list with an edit window, a card popup that lives in the address, and a tool the address can open. */
function Page() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [asking, setAsking] = useState(false);
  const [tool, setTool] = useState(params.has("tool"));
  useEffect(() => { go = navigate; edit = setEditing; routed = pathname + search; }, [navigate, pathname, search]);
  const close = () => { setEditing(null); setAsking(false); };
  return <>
    {params.has("card") && <PopupShell label="Card" onClose={() => { void navigate(-1); }}>card</PopupShell>}
    {params.has("skill") && <EditorDialog label="Skill" ownAddress onClose={() => { void navigate("/list"); }} header="Skill">skill</EditorDialog>}
    {tool && <EditorDialog label="Tool" header="Tool" onClose={() => { setTool(false); void navigate("/list", { replace: true }); }}>tool</EditorDialog>}
    {editing && <EditorDialog label={asking ? "Discard?" : "Edit"} closeDisabled={editing.saving} header="Edit"
      onClose={asking ? () => setAsking(false) : editing.dirty ? () => setAsking(true) : close}>text</EditorDialog>}
  </>;
}

async function mount(t: TestContext, first: boolean, page = "/list") {
  win.history.replaceState({ idx: 0, key: "one", usr: null }, "", first ? page : "/before");
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const App = () => <BrowserRouter><NavigationGuards><Routes>
    <Route path="/before" element={<Before />} /><Route path="*" element={<Page />} />
  </Routes></NavigationGuards></BrowserRouter>;
  await act(async () => root.render(<App />));
  t.after(async () => { await act(async () => root.unmount()); await settle(); host.remove(); });
  if (!first) await step(() => { void go(page); });
}
function Before() {
  const navigate = useNavigate();
  useEffect(() => { go = navigate; routed = "/before"; });
  return null;
}

for (const first of [true, false]) {
  const where = first ? "on a tab's first page" : "on a later page";
  const start = first ? 0 : 1;
  /** The page is as it was, with no step added or lost. */
  const unmoved = async () => {
    assert.deepEqual([at(), routed, index()], ["/list", "/list", start]);
    if (!first) { await back(); assert.equal(routed, "/before"); assert.equal(at(), "/before"); }
  };

  test(`Back closes only the window ${where}`, async (t) => {
    await mount(t, first);
    for (let round = 0; round < 2; round++) {
      await step(() => edit({}));
      assert.deepEqual(windows(), ["Edit"]);
      await back();
      assert.deepEqual(windows(), []);
    }
    await unmoved();
  });

  test(`closing or saving the window leaves no extra step ${where}`, async (t) => {
    await mount(t, first);
    await step(() => edit({}));
    await escape();
    await step(() => edit({}));
    await step(() => edit(null));
    assert.deepEqual(windows(), []);
    await unmoved();
  });

  test(`Back asks before losing text, and waits for a save ${where}`, async (t) => {
    await mount(t, first);
    await step(() => edit({ dirty: true }));
    await back();
    assert.deepEqual(windows(), ["Discard?"]);
    await back();
    assert.deepEqual(windows(), ["Edit"], "Back on the question keeps editing, as Escape does");
    await step(() => edit({ saving: true }));
    await back();
    await back();
    assert.deepEqual(windows(), ["Edit"]);
    await step(() => edit(null));
    await unmoved();
  });

  test(`a window over a card's popup closes first, then the popup ${where}`, async (t) => {
    await mount(t, first);
    await step(() => { void go("/list?card=1"); });
    await step(() => edit({}));
    assert.deepEqual(windows(), ["Card", "Edit"]);
    await back();
    assert.deepEqual(windows(), ["Card"]);
    await back();
    assert.deepEqual(windows(), []);
    await unmoved();
  });

  test(`a window with its own address closes by leaving it ${where}`, async (t) => {
    await mount(t, first);
    await step(() => { void go("/list?skill=1"); });
    assert.deepEqual(windows(), ["Skill"]);
    await back();
    assert.deepEqual(windows(), []);
    await forward();
    assert.deepEqual(windows(), ["Skill"]);
    await back();
    await unmoved();
  });

  for (const [how, close] of [["Back", back], ["Escape", escape]] as const) {
    test(`a window the address opened, closed with ${how}, tidies its own entry only ${where}`, async (t) => {
      await mount(t, first, "/list?tool=1");
      assert.deepEqual(windows(), ["Tool"]);
      await close();
      assert.deepEqual(windows(), []);
      await unmoved();
    });
  }
}
