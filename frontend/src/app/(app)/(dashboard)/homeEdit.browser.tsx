// Editing Home on Home itself (TASK-4712): drag, move, resize, hide, add back and
// reset, plus the app tiles' size and pages (TASK-4857), with nothing saved to a server.
// Run: node scripts/browser-checks/run.mjs home-edit

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const order = () => all(".home-grid [data-home-widget]").map((unit) => unit.dataset.homeWidget).join(" ");
const unit = (id: string) => document.querySelector<HTMLElement>(`.home-grid [data-home-widget="${id}"]`);
const grip = (id: string) => unit(id)?.querySelector<HTMLElement>(".home-unit__grip");
const press = async (scope: ParentNode | null | undefined, name: RegExp) => {
  const button = [...scope?.querySelectorAll<HTMLElement>("button, a, [role=radio]") ?? []].find((el) => name.test(el.ariaLabel ?? el.textContent?.trim() ?? ""));
  button?.focus();
  button?.click();
  await wait(150);
  return !!button;
};
const bar = () => document.querySelector(".home-edit-bar");
const shot = (label: string) => (window as { __shot?: (label: string) => Promise<void> }).__shot?.(label);

async function until(ready: () => unknown, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (ready()) return true;
  return false;
}

/** Drag a section's handle to a point with the mouse, and maybe press Escape before letting go. */
async function drag(id: string, to: { x: number; y: number }, cancel = false) {
  const from = grip(id)!.getBoundingClientRect();
  const start = { x: from.left + 10, y: from.top + from.height / 2 };
  const mouse = (target: EventTarget, type: string, at: { x: number; y: number }) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: at.x, clientY: at.y }));
  mouse(grip(id)!, "mousedown", start);
  for (let step = 1; step <= 8; step++) {
    mouse(document, "mousemove", { x: start.x + ((to.x - start.x) * step) / 8, y: start.y + ((to.y - start.y) * step) / 8 });
    await wait(30);
  }
  const lifted = !!document.querySelector(".home-lifted") && !!document.querySelector(".home-drop-mark");
  if (cancel) document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  else mouse(document, "mouseup", to);
  await wait(200);
  return lifted;
}

export async function verifyHomeEdit() {
  const checks: Record<string, boolean> = {};
  const realFetch = window.fetch;
  let menu: unknown;
  let version = 1;
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const writing = (init?.method ?? "GET") !== "GET";
    if (url.includes("/api/preferences/navigation")) {
      if (writing) menu = { ...await (await realFetch("/api/preferences/navigation")).json(), home: JSON.parse(String(init?.body)).home, version: ++version };
      return menu ? Response.json(menu) : realFetch(input, init);
    }
    return writing && url.includes("/api/preferences") ? Response.json({}) : realFetch(input, init);
  };
  try {
    window.history.pushState({}, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    checks["Home opens with an Edit button"] = await until(() => document.querySelector('[aria-label="Edit Home"]'));
    checks["a Home nobody edited keeps its own arrangement"] = !document.querySelector(".home-grid");
    await press(document, /^Edit Home$/);
    checks["Edit puts a handle on every section"] = await until(() => grip("bots") && grip("quotas"));
    const start = order();
    const wide = !!document.querySelector(".home-grid--wide");
    checks["two columns on a desktop, one stack on a phone"] = window.innerWidth >= 1024 ? wide : window.innerWidth >= 600 || !wide;
    checks["app tiles can't be hidden"] = !unit("tiles")?.querySelector(".home-unit__hide");

    const above = () => { const box = unit("bots")!.getBoundingClientRect(); return { x: box.left + box.width * 0.75, y: box.top + 4 }; };
    checks["a drag shows the lifted section and where it lands"] = await drag("needsYou", above(), true);
    checks["Escape puts it back"] = order() === start && !document.querySelector(".home-lifted");
    await drag("needsYou", above());
    checks["dropping it above the first section moves it there"] = order().startsWith("needsYou bots");

    grip("needsYou")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await wait(150);
    checks["an arrow key moves it one place"] = order().startsWith("bots needsYou");
    await press(unit("needsYou"), /^Move Needs you$/);
    await press(unit("needsYou"), /^Move up$/);
    checks["so does Move up"] = order().startsWith("needsYou bots");

    await press(unit("needsYou"), /^Half$/);
    await press(unit("bots"), /^Half$/);
    const [first, second] = ["needsYou", "bots"].map((id) => unit(id)!.getBoundingClientRect());
    checks[wide ? "two Halves stand side by side, one keeping its built-in column" : "two Halves stack on a phone"] = wide
      ? Math.abs(first.top - second.top) < 1 && first.left >= second.right
      : second.top >= first.bottom;
    if (wide) {
      const side = (id: string) => unit(id)!.closest<HTMLElement>("[data-home-side]")?.dataset.homeSide;
      const key = async (id: string, name: string) => {
        grip(id)!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
        await wait(150);
      };
      await key("bots", "ArrowRight");
      const [upper, lower] = ["needsYou", "bots"].map((id) => unit(id)!.getBoundingClientRect());
      checks["ArrowRight moves a Half across, under the one already there"] = side("bots") === "right" && Math.abs(lower.top - upper.bottom - 12) < 1;
      checks["the column it left says a Half can go there"] = !!document.querySelector('[data-home-side="left"] .home-grid__well');
      const empty = document.querySelector('[data-home-side="left"] .home-grid__well')!.getBoundingClientRect();
      await drag("bots", { x: empty.left + empty.width / 2, y: empty.top + empty.height / 2 });
      checks["a drag into the empty column lands there"] = side("bots") === "left" && side("needsYou") === "right";
      const top = unit("needsYou")!.getBoundingClientRect();
      await drag("bots", { x: top.left + top.width / 2, y: top.top - 20 });
      checks["let go above the top, a Half goes first in that column"] = side("bots") === "right" && unit("bots")!.getBoundingClientRect().top < unit("needsYou")!.getBoundingClientRect().top;
      await press(unit("bots"), /^Move Bots$/);
      await shot("moves");
      await press(unit("bots"), /^Move left$/);
      checks["Move left takes it back, and its handle keeps the focus"] = side("bots") === "left" && document.activeElement === grip("bots");
      await press(unit("bots"), /^Full$/);
      await key("needsYou", "ArrowUp");
      checks["a Half moves up past a Full section"] = order().startsWith("needsYou bots");
    } else {
      await press(unit("bots"), /^Move Bots$/);
      await shot("moves");
      await press(unit("bots"), /^Move up$/);
      checks["after Move up the handle keeps the focus"] = order().startsWith("bots needsYou") && document.activeElement === grip("bots");
      await press(unit("bots"), /^Move down$/);
      await press(unit("bots"), /^Full$/);
    }

    await press(unit("bots"), /^Hide Bots$/);
    checks["Hide takes a section off"] = !unit("bots");
    await press(bar(), /^Add \(/);
    await press(bar(), /^Bots$/);
    checks["Add brings it back to its place"] = order().startsWith("needsYou bots");
    checks["nothing spills sideways"] = document.documentElement.scrollWidth <= window.innerWidth;

    const size = () => document.querySelector<HTMLElement>(".home-launcher")?.dataset.tileSize;
    checks["app tiles start compact"] = size() === "compact";
    await press(unit("tiles"), /^Full size$/);
    checks["Full size makes them taller"] = size() === "full" && (document.querySelector(".home-launcher__tile")?.getBoundingClientRect().height ?? 0) >= 144;
    checks["Pages is there for whoever may change the menu"] = !!unit("tiles")?.querySelector(".home-unit__pages");
    const tiles = () => all(".home-launcher__title").map((title) => title.textContent).join(", ");
    const before = tiles();
    const check = async (label: string) => { document.querySelector<HTMLElement>(`.home-pages input[aria-label="${label}"]`)?.click(); await wait(200); };
    await press(unit("tiles"), /^Pages$/);
    const [page] = before.split(", ");
    await check(page);
    checks["unchecking a page takes its tile off"] = !tiles().split(", ").includes(page);
    await check(page);
    checks["checking it again puts it back in its place"] = tiles() === before;
    await (window as { __shot?: (label: string) => Promise<void> }).__shot?.("pages");
    checks["the open list doesn't spill sideways"] = document.documentElement.scrollWidth <= window.innerWidth;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await wait(150);
    checks["Escape closes the list and returns to Pages"] = !document.querySelector(".home-pages") && !!document.activeElement?.classList.contains("home-unit__pages");

    await press(bar(), /^Done$/);
    checks["the size stays after Done"] = size() === "full";
    checks["Done leaves the arrangement on Home"] = await until(() => !bar() && !!unit("bots") && !grip("bots"), 3000) && order().startsWith("needsYou bots");
    await press(document, /^Edit Home$/);
    await until(() => bar(), 3000);
    await press(bar(), /^Reset$/);
    await press(bar(), /^Reset Home$/);
    checks["Reset restores the original order"] = order() === start;
    checks["and the original tile size"] = size() === "compact";
    await press(bar(), /^Done$/);
    checks["and Home goes back to its own arrangement"] = await until(() => !document.querySelector(".home-grid"), 3000);

    // TASK-4934: the page looked ready for a click that did nothing, even after a refresh.
    await press(document, /^Edit Home$/);
    await until(() => unit("bots")?.querySelector('[aria-label^="Select "]'), 5000);
    const tile = unit("bots")?.querySelector<HTMLElement>('[aria-label^="Select "]');
    const at = tile?.getBoundingClientRect();
    const hit = at && document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
    checks["a bot can be clicked while editing"] = !!hit && !!tile?.contains(hit);
    hit?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    checks["and one click opens its chat"] = await until(() => window.location.pathname.startsWith("/chat/"), 3000);
  } finally {
    window.fetch = realFetch;
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
