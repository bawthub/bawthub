// TASK-5082: with a mouse, every column, filter and fleet bot is reachable
// without a scrollbar: arrows at each cut-off edge, gone at the ends, and
// empty board space drags the board. A touch screen gets none of it.
// Run: node scripts/browser-checks/run.mjs board-side-scroll
import { serveBoard, task, until, wait } from "./boardBesideChat.browser";

const at = new Date().toISOString();
const TASKS = [
  task(1, "NEEDS_USER", "Desktop companion app for the avatar", { labels: ["ops"] }),
  task(2, "REVIEW", "Search finds a note by the words inside its attachments"),
  ...Array.from({ length: 9 }, (_, i) => task(10 + i, "IN_PROGRESS", "Let the weekly report be sent to more than one address")),
  task(4, "WAITING", "Publish the new installer", { waitingOn: "RELEASE", waitingReason: "The next release" }),
  task(3, "QUEUED", "Remember the last folder used when saving", { focusRank: 1, focusedAt: at }),
  task(6, "COMPLETED", "Pictures load faster on a slow connection"),
];
const BOTS = ["Quartermaster", "Lighthouse", "Cartographer", "Bookkeeper", "Delta", "Epsilon", "Zeta", "Theta", "Kappa", "Lambda", "Sigma", "Omega", "Juniper"];

export async function verifyBoardSideScroll() {
  const { __shot: shot, __movePointer: move, __mouseButton: button } = window as unknown as {
    __shot: (label: string) => Promise<void>;
    __movePointer: (x: number, y: number) => Promise<void>;
    __mouseButton: (press: "down" | "up") => Promise<void>;
  };
  const checks: Record<string, boolean> = {};
  const restore = serveBoard(TASKS, BOTS);
  const mouse = window.matchMedia("(pointer: fine)").matches;
  const strip = () => document.querySelector<HTMLElement>("[data-lane]")!.parentElement!;
  const arrow = (what: string, side: string) => {
    const el = document.querySelector<HTMLElement>(`button[aria-label="Scroll ${what} ${side}"]`);
    return el && el.getClientRects().length && el.getAttribute("aria-hidden") !== "true" ? el : null;
  };
  const rows: [string, () => HTMLElement][] = [
    ["columns", strip],
    ["fleet", () => document.querySelector<HTMLElement>("[aria-label='Agent fleet, filter by owner']")!],
    ["toolbar", () => document.querySelector<HTMLElement>("[data-page-header-row]")!],
  ];
  // A glide takes as long as the machine makes it: wait until the row has stood still.
  const settled = async (row: () => HTMLElement) => {
    const start = performance.now();
    for (let at = row().scrollLeft, still = 0; still < 20 && performance.now() - start < 15_000;) {
      await new Promise(requestAnimationFrame);
      still = row().scrollLeft === at ? still + 1 : 0;
      at = row().scrollLeft;
    }
  };
  const over = (row: HTMLElement) => row.scrollWidth - row.clientWidth > 1;
  try {
    window.history.pushState({}, "", "/tasks/board?priority=MEDIUM");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await until(() => document.querySelector("[data-lane='doing']"));
    await wait(800);
    await shot("start");
    if (!mouse) {
      checks["touch: no arrows"] = rows.every(([what]) => !arrow(what, "left") && !arrow(what, "right"));
      checks["touch: board and fleet edges don't fade"] = rows.slice(0, 2).every(([, row]) => getComputedStyle(row()).maskImage === "none");
      return { ok: Object.values(checks).every(Boolean), checks };
    }

    checks["columns, fleet and, at 1024, the toolbar don't fit"] = over(strip()) && over(rows[1][1]()) && (window.innerWidth > 1024 || over(rows[2][1]()));
    for (const [what, row] of rows) {
      if (!over(row())) {
        checks[`${what} fits: no arrows`] = !arrow(what, "left") && !arrow(what, "right");
        continue;
      }
      checks[`${what}: no scrollbar row under it`] = what === "columns" || row().offsetHeight - row().clientHeight <= 1;
      checks[`${what}: only a right arrow at the start`] = !arrow(what, "left") && !!arrow(what, "right");
      let clicks = 0;
      for (; arrow(what, "right") && clicks < 20; clicks++) {
        arrow(what, "right")!.focus();
        arrow(what, "right")!.click();
        await settled(row);
        const box = row();
        const lined = [...box.children].some((el) => Math.abs(el.getBoundingClientRect().left - box.getBoundingClientRect().left) < 2);
        if (what === "columns" && arrow(what, "right")) checks[`click ${clicks + 1} lines a column up`] = lined;
        if (clicks === 0) await shot(`${what}-one-click`);
      }
      const end = row();
      checks[`${what}: right clicks reach the end (${clicks})`] = Math.abs(end.scrollLeft + end.clientWidth - end.scrollWidth) < 2;
      checks[`${what}: only a left arrow at the end, and it has the focus`] = !!arrow(what, "left") && document.activeElement === arrow(what, "left");
      await shot(`${what}-end`);
      while (arrow(what, "left") && clicks-- > -20) { arrow(what, "left")!.click(); await settled(row); }
      checks[`${what}: left clicks return to the start`] = row().scrollLeft < 2;
    }

    // Two quick clicks go two columns, not one and a bit.
    const starts = [...strip().children].map((el) => el.getBoundingClientRect().left - strip().getBoundingClientRect().left);
    // No pause between them: on a slow machine it outlasts the time a second click counts on.
    arrow("columns", "right")!.click();
    arrow("columns", "right")!.click();
    await settled(strip);
    checks["two quick clicks count twice"] = Math.abs(strip().scrollLeft - Math.min(starts[2], strip().scrollWidth - strip().clientWidth)) < 2;
    strip().scrollTo({ left: 0, behavior: "instant" });
    await wait(200);

    // No arrow sits over a header's button or icon it could be mistaken for hitting.
    const hit = (el: Element) => { const b = el.getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); };
    const view = strip().getBoundingClientRect();
    checks["no arrow covers a column's button"] = [...strip().querySelectorAll("header button")]
      .filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.left >= view.left && b.right <= view.right; })
      .every((el) => el.contains(hit(el)));

    // Empty space drags the board; a card and its text don't.
    const drag = async (x: number, y: number) => {
      await move(x, y);
      await button("down");
      for (const by of [5, 40, 90, 150]) await move(x - by, y);
      const moved = strip().scrollLeft;
      const selected = String(getSelection());
      await button("up");
      await wait(300);
      strip().scrollTo({ left: 0, behavior: "instant" });
      await wait(100);
      return { moved, selected };
    };
    const review = document.querySelector("[data-lane='review']")!.getBoundingClientRect();
    const under = await drag(review.left + 100, view.bottom - 60);
    const between = await drag(review.left - 5, view.top + 100);
    checks[`dragging under a short column moves the board (${under.moved})`] = under.moved > 100;
    checks[`dragging the gap between columns moves the board (${between.moved})`] = between.moved > 100;
    checks[`a drag selects no text (${under.selected}|${between.selected})`] = !under.selected && !between.selected;
    const card = document.querySelector("[data-lane='doing'] [aria-label^='TASK-']")!.getBoundingClientRect();
    checks["dragging from a card doesn't"] = (await drag(card.left + 20, card.top + 10)).moved === 0 && !document.querySelector("[role=dialog]");
    await move(5, 5);
  } finally {
    restore();
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
