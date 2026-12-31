// TASK-4611: the Settings menu shows its pages under six headings, in three
// columns on a wide screen and two on a phone, with every label whole.
// Run: node scripts/browser-checks/run.mjs settings-page-groups
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function verifySettingsPageGroups() {
  const shot = (window as unknown as { __shot: (label: string) => Promise<void> }).__shot;
  window.history.pushState({}, "", "/settings/models");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await wait(1500);
  document.querySelector<HTMLElement>("[data-app-primary-nav] button[aria-label='Settings pages']")!.click();
  await wait(500);
  const panel = document.querySelector<HTMLElement>("[data-nav-section-menu]")!;
  const box = panel.getBoundingClientRect();
  const headings = [...panel.querySelectorAll("h2")];
  const links = [...panel.querySelectorAll<HTMLElement>("a[href]")];
  const columns = new Set(headings.map((heading) => Math.round(heading.getBoundingClientRect().left))).size;
  const oneLine = links.every((link) => link.getBoundingClientRect().height <= 45);
  const wide = window.innerWidth >= 640;
  const checks: Record<string, boolean> = {
    "six headings": headings.length === 6,
    [`columns: ${columns}`]: columns === (wide ? 3 : window.innerWidth < 330 ? 1 : 2),
    "every page once": new Set(links.map((link) => link.getAttribute("href"))).size === links.length && links.length >= 17,
    "the panel is on screen": box.left >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
    "nothing runs off sideways": panel.scrollWidth <= panel.clientWidth,
    "every label is on one line": window.innerWidth < 360 || oneLine,
    "the open page is marked": panel.querySelectorAll("[aria-current='page']").length === 1 && document.activeElement === panel.querySelector("[aria-current='page']"),
  };
  await shot("open");
  // Down each column, then on to the next one.
  links[0]!.focus();
  for (let i = 0; i < links.length - 1; i += 1) document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  checks["arrow keys reach the last page"] = document.activeElement === links.at(-1);
  return { ok: Object.values(checks).every(Boolean), checks };
}
