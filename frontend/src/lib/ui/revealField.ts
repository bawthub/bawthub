/** Space left between a revealed field and whatever is above or below it. */
const GAP_PX = 8;
/** About one line of text, for a field too tall to show whole. */
const LINE_PX = 28;

function pageScroller(field: Element): HTMLElement | null {
  for (let el = field.parentElement; el && el !== document.body; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}

/**
 * Scrolls the focused field into the part of its page or dialog that can be
 * seen: above the keyboard, below the bars pinned over the top
 * (`data-typing-fold`) and above a pinned button row (`data-pinned-bar`).
 * Does nothing when it is already there.
 *
 * A field taller than that part shows the line `at` pixels down it, where it
 * was tapped. Null means its text has been typed in since, so the line is no
 * longer known: such a field moves only when none of it can be seen.
 *
 * TASK-4312: iOS scrolls the window for this, then the shell shrinks to the
 * space above the keyboard and that scroll is undone. The field stayed behind
 * the keyboard until the first letter was typed.
 */
export function revealField(field: Element, shell: HTMLElement, at: number | null = 0): void {
  const scroller = pageScroller(field);
  if (!scroller) return;
  const short = document.documentElement.dataset.typingShort !== undefined;
  const pane = scroller.getBoundingClientRect(), room = shell.getBoundingClientRect(), box = field.getBoundingClientRect();
  let top = Math.max(pane.top, room.top), bottom = Math.min(pane.bottom, room.bottom);
  // The bars lie over the page, never over a dialog.
  if (shell.contains(field)) {
    const middle = box.left + box.width / 2;
    if (!short) {
      for (const bar of document.querySelectorAll("[data-typing-fold]")) {
        const cover = bar.getBoundingClientRect();
        if (cover.height > 0 && cover.left <= middle && cover.right >= middle) top = Math.max(top, cover.bottom);
      }
    }
  }
  for (const bar of scroller.querySelectorAll("[data-pinned-bar]")) {
    if (!bar.contains(field) && getComputedStyle(bar).position === "sticky") bottom -= bar.getBoundingClientRect().height;
  }
  let from = box.top, to = box.bottom;
  if (box.height > bottom - top) {
    if (at === null && box.bottom >= top + LINE_PX && box.top <= bottom - LINE_PX) return;
    from += Math.max(0, Math.min(at ?? 0, box.height) - LINE_PX / 2);
    to = from + LINE_PX;
  }
  if (from >= top && to <= bottom) return;
  // Halfway when there is room; above a sideways keyboard at the top, so
  // that what the field is for, such as search results, starts under it.
  const spare = bottom - top - (to - from);
  scroller.scrollTop += from - top - (!short && spare > 2 * GAP_PX ? spare / 2 : GAP_PX);
}
