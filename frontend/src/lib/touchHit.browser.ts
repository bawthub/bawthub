// Run on any dev Vite page with `.touch-hit` controls, e.g. /tasks/board at 390px:
// await (await import('/src/lib/touchHit.browser.ts')).runTouchHitBrowserTests()
// Read-only: hit-tests with elementFromPoint, never clicks.
//
// TASK-1514: `.touch-hit` (globals.css) gives a thin control an invisible 44px
// hit area. Two rules:
// - A control's visible pixels are its own. A neighbour's hit area must
//   never take them (a tap on Kanban's edge must not select Status).
// - The hit area still reaches past the box. A tap in the extension must
//   not fall through to the container under it.

const MIN = 44;
const INSET = 1;

type Failure = { control: string; point: [number, number]; got: string; rule: string };

const describe = (el: Element | null) =>
  el
    ? `${el.tagName.toLowerCase()}${el.getAttribute("aria-label") ? `[${el.getAttribute("aria-label")}]` : ""} "${(el.textContent ?? "").trim().slice(0, 24)}"`
    : "nothing";

const shown = (el: HTMLElement) => {
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && !el.closest("[inert]") && getComputedStyle(el).visibility !== "hidden";
};

export async function runTouchHitBrowserTests(root: ParentNode = document) {
  const controls = [...root.querySelectorAll<HTMLElement>(".touch-hit")].filter(shown);
  if (!controls.length) throw new Error("No visible .touch-hit controls on this page");
  const failures: Failure[] = [];
  const owner = (x: number, y: number) => document.elementFromPoint(x, y);

  for (const control of controls) {
    const box = control.getBoundingClientRect();
    const name = describe(control);

    // Visible pixels: a 5×3 grid across the box, edges included. The top and
    // bottom rows stop where the rounded corners start: hit-testing follows
    // border-radius, so a corner's cut-off is a gap, not the control.
    const radius = Math.min(parseFloat(getComputedStyle(control).borderTopLeftRadius) || 0, box.width / 2, box.height / 2);
    for (const fx of [0, 0.25, 0.5, 0.75, 1]) {
      for (const fy of [0, 0.5, 1]) {
        const inset = fy === 0.5 ? INSET : Math.max(INSET, radius);
        const x = box.left + inset + fx * (box.width - 2 * inset);
        const y = box.top + INSET + fy * (box.height - 2 * INSET);
        const hit = owner(x, y);
        const other = hit?.closest<HTMLElement>(".touch-hit");
        // Only the neighbour's hit area counts: a control that sits on top
        // with its own box (an open overlay) is covering, not stealing.
        const otherBox = other?.getBoundingClientRect();
        const inOtherBox = otherBox && x >= otherBox.left && x <= otherBox.right && y >= otherBox.top && y <= otherBox.bottom;
        if (other && other !== control && !inOtherBox && !control.contains(other) && !other.contains(control)) {
          failures.push({ control: name, point: [x, y], got: describe(other), rule: "neighbour hit area covers visible pixels" });
        }
      }
    }

    // A field inside a control (the search box's input) takes its own taps:
    // the control's hit area must not cover it.
    for (const field of control.querySelectorAll<HTMLElement>("input, textarea, select, button, a[href]")) {
      if (!shown(field)) continue;
      const inner = field.getBoundingClientRect();
      const x = inner.left + inner.width / 2;
      const y = inner.top + inner.height / 2;
      const hit = owner(x, y);
      if (hit && !field.contains(hit)) {
        failures.push({ control: name, point: [x, y], got: describe(hit), rule: "hit area covers a field inside the control" });
      }
    }

    // Reach: just inside the 44px band above and below a thin box.
    if (box.height < MIN - 2 * INSET) {
      const reach = (MIN - box.height) / 2 - INSET;
      const x = box.left + box.width / 2;
      for (const y of [box.top - reach, box.bottom + reach]) {
        const hit = owner(x, y);
        if (hit && hit !== control && hit.contains(control)) {
          failures.push({ control: name, point: [x, y], got: describe(hit), rule: "hit area falls through to its container" });
        }
      }
    }
  }

  if (failures.length) {
    throw new Error(`touch-hit: ${failures.length} failure(s)\n${failures.map((f) => `${f.rule}: ${f.control} at (${f.point.map((v) => v.toFixed(1)).join(", ")}) → ${f.got}`).join("\n")}`);
  }
  return { controls: controls.length };
}
