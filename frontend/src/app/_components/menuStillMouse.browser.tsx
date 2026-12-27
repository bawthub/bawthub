// TASK-4336 regression: a section menu opens for a mouse that moves onto it, not
// for a still one that something (Undo in a notice) was covering it from.
// Run: node scripts/browser-checks/run.mjs menu-still-mouse
// It drives the app's own menu bar with the real mouse, which that runner provides.
type MovePointer = (x: number, y: number) => Promise<void>;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Longer than a menu waits before it opens or closes. */
const SETTLED_MS = 500;
const isOpen = () => !!document.querySelector("[data-nav-section-menu]");

export async function verifyMenuStillMouse() {
  const move = (window as unknown as { __movePointer: MovePointer }).__movePointer;
  const middle = Math.round(window.innerWidth / 2);
  const pill = document.querySelector<HTMLElement>("[data-app-primary-nav] button[aria-label$=' pages']")!.parentElement!;
  const box = pill.getBoundingClientRect();
  const [x, y] = [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)];
  const cover = document.createElement("button");
  cover.style.cssText = `position:fixed;top:0;left:${x - 40}px;width:80px;height:80px;z-index:9000`;
  const checks: Record<string, boolean> = {};
  try {
    await move(middle, 400);
    document.body.append(cover);
    await move(x, y + 1);
    await move(x, y);
    await wait(SETTLED_MS);
    checks["covered, the menu is shut"] = !isOpen() && document.elementFromPoint(x, y) === cover;
    cover.remove();
    await wait(SETTLED_MS);
    checks["the still mouse is on the menu"] = pill.matches(":hover");
    checks["uncovered under a still mouse, it stays shut"] = !isOpen();
    await move(x + 1, y);
    await wait(SETTLED_MS);
    checks["a nudge doesn't open it"] = !isOpen();
    await move(middle, 400);
    await wait(SETTLED_MS);
    // A busy browser sends the uncovered menu's enter event with the next move, not before it.
    document.body.append(cover);
    await move(x, y);
    await wait(SETTLED_MS);
    cover.remove();
    const nudged = move(x + 1, y);
    for (const busyUntil = performance.now() + 200; performance.now() < busyUntil;);
    await nudged;
    await wait(SETTLED_MS);
    checks["nudged as it is uncovered, it stays shut"] = !isOpen();
    await move(middle, 400);
    await wait(SETTLED_MS);
    await move(x, y);
    await wait(SETTLED_MS);
    checks["moving onto it opens it"] = isOpen();
  } finally {
    cover.remove();
    await move(middle, 700);
    await wait(SETTLED_MS);
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
