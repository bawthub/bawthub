import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { markChatPaneFocused, registerChatPane, type ChatPane } from "../appActions/chatPanes";
import { testChat } from "../appActions/testChat";
import { focusComposerShortcut } from "./focusComposerShortcut";
import { useSplitView } from "./useSplitView";
const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  document: { configurable: true, value: win.document }, Element: { configurable: true, value: win.Element },
  getComputedStyle: { configurable: true, value: win.getComputedStyle.bind(win) },
});
const visible = <T extends Element>(el: T): T => { Object.defineProperty(el, "getClientRects", { value: () => [{ width: 100, height: 40 }] }); return el; };
let closes: Array<() => void> = [];
beforeEach(() => { document.body.replaceChildren(); closes.forEach((close) => close()); closes = []; useSplitView.setState({ pinnedBot: null }); });
function chat(botId: string) {
  const el = input(); const column = document.createElement("div"); column.append(el); document.body.append(column);
  const pane: ChatPane = { element: () => column, context: () => testChat({ botId }) };
  closes.push(registerChatPane(pane)); return { el, pane };
}
function input() { const el = visible(document.createElement("textarea")); el.dataset.chatComposer = "true"; el.value = "unchanged draft"; document.body.append(el); return el; }
function key(target: Element = document.body, options: ConstructorParameters<typeof win.KeyboardEvent>[1] = {}) {
  const event = new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event as unknown as Event); return event as unknown as KeyboardEvent;
}
test("Enter focuses one visible composer without inserting text or moving caret", () => {
  const el = input(); el.setSelectionRange(3, 3); const event = key();
  assert.equal(focusComposerShortcut(event), true); assert.ok(document.activeElement === el); assert.equal(event.defaultPrevented, true);
  assert.equal(el.value, "unchanged draft"); assert.equal(el.selectionStart, 3);
});
for (const options of [{ key: "?" }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { ctrlKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
  test(`modified/repeated/composing key is untouched: ${JSON.stringify(options)}`, () => { const el = input(); const event = key(document.body, options); assert.equal(focusComposerShortcut(event), false); assert.notEqual(document.activeElement, el); assert.equal(event.defaultPrevented, false); });
}
test("configured shortcut or local preventDefault keeps ownership", () => {
  input(); const event = key(); event.preventDefault(); assert.equal(focusComposerShortcut(event), false);
});
for (const html of ['<input>', '<textarea></textarea>', '<select></select>', '<button></button>', '<a href="/fixture">link</a>', '<details><summary>open</summary></details>', '<div tabindex="0"></div>', '<div role="button"></div>', '<div contenteditable="true"><span></span></div>', '<div role="textbox"><span></span></div>', '<div role="combobox"></div>', '<div role="menu"></div>', '<div role="listbox"></div>', '<div role="tree"></div>', '<div role="grid"></div>', '<div data-shortcut-recorder></div>', '<div data-keyboard-owner></div>']) {
  test(`does not steal a key from ${html}`, () => { const composer = input(); const host = document.createElement("div"); host.innerHTML = html; document.body.append(host); const target = host.querySelector("span,summary") ?? host.firstElementChild!; const event = key(target); assert.equal(focusComposerShortcut(event), false); assert.notEqual(document.activeElement, composer); assert.equal(event.defaultPrevented, false); });
}
function scrollRegion() {
  const scroller = document.createElement("div");
  scroller.tabIndex = 0;
  scroller.setAttribute("data-composer-enter-background", "");
  document.body.append(scroller);
  return scroller;
}
test("Enter from the focused transcript goes to the composer; arrow keys stay native", () => {
  const composer = input();
  composer.setSelectionRange(3, 3);
  const scroller = scrollRegion();
  scroller.focus();
  assert.ok(document.activeElement === scroller);
  const arrow = key(scroller, { key: "ArrowUp" });
  assert.equal(focusComposerShortcut(arrow), false);
  assert.equal(arrow.defaultPrevented, false);
  assert.ok(document.activeElement === scroller);
  const enter = key(scroller);
  assert.equal(focusComposerShortcut(enter), true);
  assert.equal(enter.defaultPrevented, true);
  assert.ok(document.activeElement === composer);
  assert.equal(composer.value, "unchanged draft");
  assert.equal(composer.selectionStart, 3);
});
test("nested controls and explicit Enter owners still own keys inside a scroll region", () => {
  input();
  const scroller = scrollRegion();
  scroller.innerHTML = '<button type="button">Tool</button><div role="button" tabindex="0">Reasoning</div><div tabindex="0">Other widget</div>';
  for (const control of scroller.querySelectorAll<HTMLElement>("button, [tabindex]")) {
    control.focus();
    const enter = key(control);
    assert.equal(focusComposerShortcut(enter), false, control.textContent ?? "");
    assert.equal(enter.defaultPrevented, false);
    assert.ok(document.activeElement === control);
  }
  scroller.setAttribute("data-keyboard-owner", "");
  scroller.focus();
  const enter = key(scroller);
  assert.equal(focusComposerShortcut(enter), false);
  assert.equal(enter.defaultPrevented, false);
  assert.ok(document.activeElement === scroller);
});
for (const html of ['<dialog open></dialog>', '<div role="dialog"></div>', '<div role="alertdialog"></div>', '<div aria-modal="true"></div>']) {
  test(`visible dialog blocks background focus: ${html}`, () => { input(); const host = document.createElement("div"); host.innerHTML = html; visible(host.firstElementChild!); document.body.append(host); assert.equal(focusComposerShortcut(key()), false); });
}
test("no visible composer, or several with none pinned or used, leaves Enter untouched", () => {
  assert.equal(focusComposerShortcut(key()), false);
  chat("scout"); chat("rook");
  const event = key();
  assert.equal(focusComposerShortcut(event), false); assert.equal(event.defaultPrevented, false);
});
test("several chats: the pinned bot's composer, even after typing in another", () => {
  useSplitView.setState({ pinnedBot: "rook" });
  const scout = chat("scout"); const rook = chat("rook");
  assert.equal(focusComposerShortcut(key()), true); assert.ok(document.activeElement === rook.el);
  rook.el.blur(); markChatPaneFocused(scout.pane);
  assert.equal(focusComposerShortcut(key()), true); assert.ok(document.activeElement === rook.el);
});
test("several chats, none pinned or the pinned one not on screen: the one used last", () => {
  chat("scout"); const rook = chat("rook"); markChatPaneFocused(rook.pane);
  for (const pinnedBot of [null, "nova"]) {
    useSplitView.setState({ pinnedBot }); rook.el.blur();
    assert.equal(focusComposerShortcut(key()), true); assert.ok(document.activeElement === rook.el);
  }
});
test("a pinned composer that can't be typed in is skipped", () => {
  useSplitView.setState({ pinnedBot: "nova" });
  chat("nova").el.disabled = true; chat("scout"); const rook = chat("rook"); markChatPaneFocused(rook.pane);
  assert.equal(focusComposerShortcut(key()), true); assert.ok(document.activeElement === rook.el);
});
test("hidden/disabled/read-only/inert composers cannot receive shortcut focus", () => {
  for (const mode of ["hidden", "disabled", "readOnly", "inert"]) {
    document.body.replaceChildren(); const el = mode === "hidden" ? document.createElement("textarea") : input(); el.dataset.chatComposer = "true";
    if (mode === "hidden") { Object.defineProperty(el, "getClientRects", { value: () => [] }); document.body.append(el); }
    else if (mode === "inert") el.setAttribute("inert", ""); else if (mode === "disabled") el.disabled = true; else el.readOnly = true;
    assert.equal(focusComposerShortcut(key()), false, mode);
  }
});
test("bubble listener yields to a child key handler and cleans up normally", () => {
  const el = input(); const owner = document.createElement("button"); document.body.append(owner);
  owner.addEventListener("keydown", e => e.preventDefault());
  const listener = (e: InstanceType<typeof win.Event>) => { focusComposerShortcut(e as unknown as KeyboardEvent); }; win.addEventListener("keydown", listener);
  try { key(owner); assert.notEqual(document.activeElement, el); }
  finally { win.removeEventListener("keydown", listener); }
});
