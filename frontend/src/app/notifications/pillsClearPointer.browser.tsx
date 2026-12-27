// TASK-4111 regression: the live notice row keeps clear of the button under a
// still pointer, instead of bouncing on and off it, and pills stay reachable.
// Run: node scripts/browser-checks/run.mjs pills-clear-pointer
// It drives the app's own row with the real mouse, which that runner provides.
import { useNotificationStore as store } from "@/lib/notifications/useNotificationStore";
import type { RelayPhase } from "@/lib/notifications/useNotificationStore";

type MovePointer = (x: number, y: number) => Promise<void>;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const frame = () => new Promise(requestAnimationFrame);
/** Longer than the row's wait before it goes back up. */
const SETTLED_MS = 1000;

const relay = (id: string, phase: RelayPhase = "working") => store.getState().notify(`message ${id}`, {
  dedupeKey: id, replace: true, durationMs: 60_000, relay: { from: "alpha", to: "beta", phase },
});
const pills = () => [...document.querySelectorAll<HTMLElement>(".event-ticker > li")];
const pillTop = () => pills()[0]?.getBoundingClientRect().top ?? null;
const clear = () => store.setState({ notifications: [], relayQuietUntil: 0 });

export async function verifyPillsClearPointer() {
  const move = (window as unknown as { __movePointer: MovePointer }).__movePointer;
  const middle = Math.round(window.innerWidth / 2);
  // A toolbar button at the top of the page, like the Playground viewer's.
  const button = document.createElement("button");
  button.textContent = "Approve";
  button.style.cssText = `position:fixed;top:6px;left:${middle - 60}px;width:120px;height:48px;z-index:9000;background:#1e293b;color:white`;
  document.body.append(button);
  const checks: Record<string, boolean> = {};

  /** Where the pills sat, frame by frame, and whether the button stayed clear. */
  const hold = async (x: number, y: number, during: () => Promise<void>) => {
    const tops = new Set<number>();
    let covered = false;
    let done = false;
    const watching = (async () => {
      while (!done) {
        await frame();
        for (const pill of pills()) {
          const box = pill.getBoundingClientRect();
          tops.add(Math.round(box.top));
          covered ||= box.top < button.getBoundingClientRect().bottom;
        }
        covered ||= document.elementFromPoint(x, y) !== button;
      }
    })();
    await during();
    done = true;
    await watching;
    return { still: tops.size === 1, covered };
  };

  try {
    // Top edge, middle and bottom edge of the button.
    for (const y of [8, 30, 52]) {
      clear();
      await move(middle, y);
      const held = await hold(middle, y, async () => {
        relay("one");
        await wait(SETTLED_MS);
        relay("one", "sent");
        relay("two");
        await wait(SETTLED_MS);
        store.setState({ notifications: store.getState().notifications.slice(1) });
        await wait(SETTLED_MS);
      });
      checks[`row holds still with the pointer at ${y}px`] = held.still;
      checks[`button stays clear with the pointer at ${y}px`] = !held.covered;
    }

    // Straight down from the button onto a pill, which then waits to be pressed.
    const dropped = pills()[0].getBoundingClientRect();
    for (let y = 52; y < dropped.top + dropped.height / 2; y += 4) await move(middle, y);
    await wait(SETTLED_MS);
    checks["a pill can be reached from the button"] =
      pillTop() === dropped.top && !!document.elementFromPoint(middle, dropped.top + dropped.height / 2)?.closest(".event-ticker > li");

    // Away from both: back on the bar, and it stays there.
    await move(middle, 400);
    await wait(SETTLED_MS);
    checks["the row goes back up"] = pillTop()! < button.getBoundingClientRect().bottom - 20;

    // One jump from the button into a frame, like an HTML mockup in the viewer:
    // the page gets a pointerover and no move. The viewer's frame is sandboxed;
    // this one isn't, because the runner's injected mouse sends the page nothing
    // at all for a sandboxed frame. A real mouse sends pointerover for both.
    const mockup = document.createElement("iframe");
    mockup.srcdoc = "<p>mockup</p>";
    mockup.style.cssText = "position:fixed;inset:200px 0 0 0;width:100%;height:400px;z-index:9000;background:white";
    document.body.append(mockup);
    await wait(300);
    await move(middle, 30);
    await wait(100);
    checks["the row is down before the jump"] = pillTop()! >= button.getBoundingClientRect().bottom;
    await move(middle, 400);
    await wait(SETTLED_MS);
    checks["the row goes back up after a jump into a frame"] = pillTop()! < 20;
    mockup.remove();
    await move(middle, 401);

    // Touch has no resting pointer: the row rests below the button by itself.
    const touched = () => document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "touch", clientX: middle, clientY: 400 }));
    touched();
    await wait(100);
    checks["by touch the row rests below the button"] = pillTop()! >= button.getBoundingClientRect().bottom;
    clear();
    relay("three");
    await frame();
    checks["by touch a new pill never lands on the button"] = pillTop()! >= button.getBoundingClientRect().bottom;
    button.style.display = "none";
    touched();
    await wait(SETTLED_MS);
    checks["by touch the row still sits on the menu bar"] = pillTop()! < 20;
    button.style.display = "";
    button.click();
    await wait(500);
    checks["by touch it moves when a press opens a toolbar under it"] = pillTop()! >= button.getBoundingClientRect().bottom;

    // The menu's own links.
    button.remove();
    const link = document.querySelector<HTMLElement>("[data-app-primary-nav] a, [data-app-primary-nav] button")!;
    const box = link.getBoundingClientRect();
    await move(Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2));
    await wait(100);
    checks["hovering the menu moves the row below it"] = pillTop()! >= Math.floor(box.bottom);

    // A notice with its own button: it waits for a mouse coming up from the page.
    clear();
    await move(middle, 400);
    await wait(SETTLED_MS);
    let undone = 0;
    const offerUndo = () => store.getState().notify("Archived: Report", { action: { label: "Undo", onClick: () => { undone++; } } });
    offerUndo();
    await wait(400);
    const undo = [...document.querySelectorAll<HTMLElement>(".event-ticker button")].find((el) => el.textContent === "Undo")!;
    const target = undo.getBoundingClientRect();
    const [x, y] = [Math.round(target.left + target.width / 2), Math.round(target.top + target.height / 2)];
    for (let at = 400; at > y; at -= 3) await move(x, at);
    await move(x, y);
    await wait(100);
    const hit = document.elementFromPoint(x, y);
    checks["Undo stays put for a mouse coming up to it"] = hit === undo;
    (hit as HTMLElement | null)?.click();
    checks["Undo can be pressed there"] = undone === 1;
    // The mouse is still on the menu: the next one gets out of its way.
    await wait(SETTLED_MS);
    offerUndo();
    await wait(400);
    checks["one that arrives under a still mouse moves away"] = !document.elementFromPoint(x, y)?.closest(".event-ticker > li");

    // On the way up, a page button under the row's bottom edge (TASK-4314).
    const rowBottom = document.querySelector<HTMLElement>(".event-ticker")!.closest("aside")!.offsetHeight;
    const comeUpOver = async (shown: number) => {
      button.style.top = `${rowBottom + shown - 28}px`;
      button.style.left = `${x - 60}px`;
      button.style.height = "28px";
      document.body.append(button);
      clear();
      await move(x, 400);
      await wait(SETTLED_MS);
      offerUndo();
      await wait(400);
      for (let at = rowBottom + 60; at > rowBottom + shown / 2; at -= 3) await move(x, at);
      await wait(100);
    };
    await comeUpOver(20);
    checks["a button that mostly shows stays pressable"] = document.elementFromPoint(x, rowBottom + 10) === button;
    for (let at = rowBottom + 10; at > y; at -= 3) await move(x, at);
    await move(x, y);
    await wait(100);
    checks["Undo stays put across a button it only clips"] = document.elementFromPoint(x, y)?.textContent === "Undo";
    await comeUpOver(8);
    checks["a button it mostly covers is cleared"] = pillTop()! >= button.getBoundingClientRect().bottom;
  } finally {
    button.remove();
    clear();
    await move(middle, 400);
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
