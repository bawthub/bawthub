import { isShortcutTypingTarget } from "@/lib/navigation/shortcuts";

// An explicitly marked scroll region can be tabbable without owning Enter.
// The exemption only affects tabindex; nested controls and other owners still win.
const keyOwnerSelector = 'input,textarea,select,button,a[href],summary,[tabindex]:not([data-composer-enter-background]),[contenteditable]:not([contenteditable="false"]),[role="button"],[role="textbox"],[role="combobox"],[role="menu"],[role="listbox"],[role="tree"],[role="grid"],[data-shortcut-recorder],[data-keyboard-owner]';
const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";

/** Why the last keydown did or didn't move focus to the composer. Read by the DEV key diagnostic. */
export const lastComposerShortcutDecision: { event: KeyboardEvent | null; reason: string } = { event: null, reason: "" };

const describe = (element: Element) => `${element.tagName.toLowerCase()}${element.className && typeof element.className === "string" ? `.${element.className.trim().split(/\s+/)[0]}` : ""}`;

function decide(event: KeyboardEvent): string {
  if (event.defaultPrevented) return "defaultPrevented";
  if (event.repeat) return "repeat";
  if (event.isComposing) return "isComposing";
  if (event.keyCode === 229) return "keyCode229";
  if (event.key !== "Enter") return "notEnter";
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return "modifier";
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (isShortcutTypingTarget(target)) return "typingTarget";
  const owner = target?.closest(keyOwnerSelector);
  if (owner) return `keyOwner:${describe(owner)}`;
  if ([...document.querySelectorAll('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"]')].some(visible)) return "dialogOpen";
  const candidates = [...document.querySelectorAll<HTMLTextAreaElement>("textarea[data-chat-composer]")]
    .filter(element => !element.disabled && !element.readOnly && !element.closest("[inert]") && visible(element));
  if (candidates.length !== 1) return `composerCandidates:${candidates.length}`;
  candidates[0].focus({ preventScroll: true });
  if (document.activeElement !== candidates[0]) return "focusRefused";
  event.preventDefault();
  return "focused";
}

/** Bubble-phase fallback: configured navigation and local key owners go first.
 * Never inserts a newline, moves the caret, submits, or guesses which split pane owns
 * the input. An ambiguous multi-composer surface deliberately keeps the key.
 */
export function focusComposerShortcut(event: KeyboardEvent): boolean {
  const reason = decide(event);
  lastComposerShortcutDecision.event = event;
  lastComposerShortcutDecision.reason = reason;
  return reason === "focused";
}
