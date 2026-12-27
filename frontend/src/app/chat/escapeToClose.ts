/** The parts of a keydown event the dialog's Escape rule reads. */
export interface EscapeKeyEvent {
  key: string;
  defaultPrevented: boolean;
  target: EventTarget | null;
}

interface TargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
}

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
// Custom controls (e.g. @/lib/ui Select's button[role=combobox]) own their Escape.
const KEYBOARD_ROLES = new Set(["combobox", "listbox", "option", "textbox", "searchbox", "spinbutton", "slider"]);

function ownsEscape(target: EventTarget | null): boolean {
  const el = target as TargetLike | null;
  if (!el || typeof el !== "object") return false;
  if (el.isContentEditable) return true;
  if (el.tagName && EDITABLE_TAGS.has(el.tagName.toUpperCase())) return true;
  // An open list closes through the shared overlay stack, so let Escape reach it.
  if (el.getAttribute?.("aria-expanded") === "true") return false;
  const role = el.getAttribute?.("role") ?? null;
  return role !== null && KEYBOARD_ROLES.has(role);
}

/**
 * Whether Escape should close a dialog that hosts an editor. Not when a
 * control already handled it (defaultPrevented, e.g. a Select closing its
 * listbox) and not while focus is in a field or keyboard widget: closing then
 * would drop an unsaved draft.
 */
export function shouldCloseOnEscape(event: EscapeKeyEvent): boolean {
  return event.key === "Escape" && !event.defaultPrevented && !ownsEscape(event.target);
}
