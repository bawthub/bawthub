import assert from "node:assert/strict";
import test from "node:test";
import { shouldCloseOnEscape } from "./escapeToClose";

const el = (tagName: string, attrs: Record<string, string> = {}, isContentEditable = false) => ({
  tagName,
  isContentEditable,
  getAttribute: (name: string) => attrs[name] ?? null,
}) as unknown as EventTarget;

const esc = (target: EventTarget | null, defaultPrevented = false) =>
  ({ key: "Escape", defaultPrevented, target });

test("Escape on the dialog chrome closes it", () => {
  assert.equal(shouldCloseOnEscape(esc(el("BUTTON"))), true);
  assert.equal(shouldCloseOnEscape(esc(el("DIV"))), true);
  assert.equal(shouldCloseOnEscape(esc(null)), true);
});

test("other keys never close", () => {
  assert.equal(shouldCloseOnEscape({ key: "Enter", defaultPrevented: false, target: el("DIV") }), false);
});

test("an Escape a control already consumed does not close (open Select listbox)", () => {
  // Loopy r1 B1: @/lib/ui Select calls preventDefault and the event still bubbles.
  assert.equal(shouldCloseOnEscape(esc(el("BUTTON", { role: "combobox" }), true)), false);
  assert.equal(shouldCloseOnEscape(esc(el("DIV"), true)), false);
});

test("Escape on an open Select reaches the overlay stack, which closes its list first", () => {
  assert.equal(shouldCloseOnEscape(esc(el("BUTTON", { role: "combobox", "aria-expanded": "true" }))), true);
  assert.equal(shouldCloseOnEscape(esc(el("BUTTON", { role: "combobox", "aria-expanded": "false" }))), false);
});

test("focus in a field or custom keyboard widget keeps the draft", () => {
  assert.equal(shouldCloseOnEscape(esc(el("INPUT"))), false);
  assert.equal(shouldCloseOnEscape(esc(el("textarea"))), false);
  assert.equal(shouldCloseOnEscape(esc(el("SELECT"))), false);
  assert.equal(shouldCloseOnEscape(esc(el("DIV", {}, true))), false);
  assert.equal(shouldCloseOnEscape(esc(el("BUTTON", { role: "combobox" }))), false);
  assert.equal(shouldCloseOnEscape(esc(el("LI", { role: "option" }))), false);
});
