// How many Look at items Home shows (TASK-4953): each choice's rows, a short last
// page that keeps its height, and a header that fits down to the narrowest phone.
// Run: node scripts/browser-checks/run.mjs home-look-at
import { emitAppEvent } from "@/lib/appEvents";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const shot = (label: string) => (window as { __shot?: (label: string) => Promise<void> }).__shot?.(label);
const panel = () => document.querySelector<HTMLElement>(".home-look-at");
const list = () => panel()!.querySelector("ol")!;
const count = () => list().children.length;
const range = () => panel()?.querySelector("output")?.textContent;
const menu = () => panel()!.querySelector<HTMLElement>('[role="combobox"]')!;

async function until(ready: () => unknown, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (ready()) return true;
  return false;
}
async function press(name: string) {
  panel()!.querySelector<HTMLElement>(`[aria-label="${name}"]`)!.click();
  await wait(150);
}
async function pick(rows: number) {
  menu().click();
  await until(() => document.querySelector('[role="option"]'), 3000);
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent?.trim() === `Show ${rows}`)?.click();
  await wait(300);
}

const items = Array.from({ length: 23 }, (_, i) => ({
  id: `item-${i + 1}`,
  text: i % 3 ? `Release notes, part ${i + 1}` : `A longer subject that says what changed in the settings page, number ${i + 1}`,
  ask: i % 2 ? "Which of the two layouts should stay?" : null,
  task: i % 2 ? `TASK-${1200 + i}` : null,
  link: `/tasks/tasks/TASK-${1200 + i}`, setBy: "alpha", setAt: new Date(Date.now() - i * 3_600_000).toISOString(), dismissedAt: null,
}));

export async function verifyHomeLookAt() {
  const checks: Record<string, boolean> = {};
  const realFetch = window.fetch;
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/look-at")) return Response.json({ items });
    return (init?.method ?? "GET") !== "GET" && url.includes("/api/preferences") ? Response.json({}) : realFetch(input, init);
  };
  // A test machine's system-ui can be a monospace, far wider than any phone's; this has Arial's widths.
  document.body.style.fontFamily = '"Liberation Sans", Arial, sans-serif';
  try {
    window.history.pushState({}, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    checks["Look at opens on six"] = await until(() => panel() && range() === "1–6 of 23") && count() === 6;
    // Home fades in.
    await wait(800);
    panel()!.scrollIntoView({ block: "center" });
    menu().click();
    checks["the range opens four choices"] = await until(() => document.querySelectorAll('[role="option"]').length === 4, 3000);
    await wait(250);
    await shot("menu");
    menu().click();
    await wait(250);

    for (const rows of [3, 6, 10, 20]) {
      await pick(rows);
      checks[`${rows} shows ${rows} rows`] = count() === rows;
      const height = list().getBoundingClientRect().height;
      while (!panel()!.querySelector<HTMLButtonElement>(`[aria-label="Next ${rows}"]`)!.disabled) await press(`Next ${rows}`);
      const left = 23 % rows;
      const last = list().getBoundingClientRect().height;
      checks[`${rows}: the last page has ${left} rows and the same height (${height} then ${last})`] = count() === left && Math.abs(last - height) < 1;
      await shot(`last-page-of-${rows}`);
      while (!panel()!.querySelector<HTMLButtonElement>(`[aria-label="Previous ${rows}"]`)!.disabled) await press(`Previous ${rows}`);
      await shot(`show-${rows}`);
    }

    await pick(10);
    await press("Next 10");
    const home = document.querySelector<HTMLElement>("main.home-shell")!;
    const margins = window.innerWidth - home.getBoundingClientRect().width;
    const measure = async (pages: string, twoLinesFrom: number) => {
      for (const width of window.innerWidth < 500 ? [390, 360, 320] : [window.innerWidth]) {
        home.style.width = `${width - margins}px`;
        await wait(200);
        const head = panel()!.querySelector<HTMLElement>(".home-look-at__head")!;
        head.scrollIntoView({ block: "center" });
        const parts = [head.querySelector("h2")!, ...head.querySelectorAll("button")].map((el) => el.getBoundingClientRect());
        const inside = head.getBoundingClientRect();
        const clear = parts.every((a, i) => a.left >= inside.left - 0.5 && a.right <= inside.right + 0.5
          && parts.every((b, j) => i === j || a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5));
        const lines = width <= twoLinesFrom ? 2 : 1;
        checks[`${pages} at ${width}px: the header takes ${lines} line(s), nothing cut or overlapping (${Math.round(inside.height)}px)`] =
          clear && Math.round(inside.height / 44) === lines;
        checks[`${pages} at ${width}px: full-size arrows and the menu's own arrow`] = menu().querySelector("svg")!.getBoundingClientRect().width > 0
          && [...head.querySelectorAll('[aria-label^="Next "], [aria-label^="Previous "]')].every((el) => el.getBoundingClientRect().width >= 44);
        await shot(`${pages}-${width}`);
      }
    };
    await measure("several-pages", 360);
    await pick(20);
    emitAppEvent("app:look-at-changed", { _type: "look_at_changed", user_id: "fixture", at: Date.now(), items: items.slice(0, 20) });
    checks["20 of 20 needs no arrows and keeps the menu"] = await until(() => range() === "1–20 of 20", 3000) && !panel()!.querySelector('[aria-label^="Next "]');
    await measure("one-page", 0);
    home.style.width = "";
  } finally {
    window.fetch = realFetch;
    document.body.style.fontFamily = "";
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
