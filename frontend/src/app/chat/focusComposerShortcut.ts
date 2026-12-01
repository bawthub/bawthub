import { isShortcutTypingTarget } from "@/lib/navigation/shortcuts";

// An explicitly marked scroll region can be tabbable without owning Enter.
// The exemption only affects tabindex; nested controls and other owners still win.
const keyOwnerSelector = 'input,textarea,select,button,a[href],summary,[tabindex]:not([data-composer-enter-background]),[contenteditable]:not([contenteditable="false"]),[role="button"],[role="textbox"],[role="combobox"],[role="menu"],[role="listbox"],[role="tree"],[role="grid"],[data-shortcut-recorder],[data-keyboard-owner]';
const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";

/** Bubble-phase fallback: configured navigation and local key owners go first.
 * Never inserts a newline, moves the caret, submits, or guesses which split pane owns
 * the input. An ambiguous multi-composer surface deliberately keeps the key.
 */
export function focusComposerShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229
    || event.key !== "Enter" || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (isShortcutTypingTarget(target) || target?.closest(keyOwnerSelector)) return false;
  if ([...document.querySelectorAll('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"]')].some(visible)) return false;
  const candidates = [...document.querySelectorAll<HTMLTextAreaElement>("textarea[data-chat-composer]")]
    .filter(element => !element.disabled && !element.readOnly && !element.closest("[inert]") && visible(element));
  if (candidates.length !== 1) return false;
  candidates[0].focus({ preventScroll: true });
  if (document.activeElement !== candidates[0]) return false;
  event.preventDefault();
  return true;
}
