// Run on dev Vite at /tasks/board in a <=899px viewport:
// await (await import('/src/app/(app)/(dashboard)/tasks/board/useBoardChrome.browser.ts')).runBoardChromeBrowserTests()
// DOM-only fixture: no task data or backend writes.
//
// TASK-1491: the active column's scroll moves the board chrome (second menu,
// toolbar, fleet strip, pager tabs) up as one block, 1:1, until the tabs pin
// under the app nav. Background columns never move it.
const frames = async (count = 2) => {
  for (let index = 0; index < count; index++) await new Promise(requestAnimationFrame);
};

export async function runBoardChromeBrowserTests() {
  if (location.pathname !== "/tasks/board" || window.innerWidth >= 900) {
    throw new Error("Open the board at a mobile viewport before running this check");
  }
  const tabs = document.querySelector<HTMLElement>('[aria-label="Board columns"]');
  const selected = tabs?.querySelector<HTMLElement>('[aria-selected="true"]');
  const column = document.getElementById(selected?.getAttribute("aria-controls") ?? "");
  const cards = column?.querySelector<HTMLElement>("[data-board-scroll]");
  const parts = [...document.querySelectorAll<HTMLElement>("[data-mobile-chrome]")].filter(
    (part) => part.getAttribute("data-mobile-chrome") !== "sticky",
  );
  const navBottom = document.getElementById("secondary-nav-portal")?.getBoundingClientRect().top;
  if (!tabs || !cards || !parts.length || navBottom === undefined) throw new Error("Missing board chrome or column");

  const saved = cards.scrollTop;
  const tops = () => parts.map((part) => part.getBoundingClientRect().top);
  const at = async (scroller: HTMLElement, top: number) => {
    scroller.scrollTop = top;
    await frames();
    return tops();
  };
  try {
    const rest = await at(cards, 0);
    const travel = rest[parts.indexOf(tabs)] - navBottom;
    const max = cards.scrollHeight - cards.clientHeight;
    if (travel <= 0) throw new Error(`Tabs rest above the app nav: ${travel}`);
    // Every column, however short, can scroll the chrome's whole travel.
    if (max < travel - 1) throw new Error(`Active column can scroll ${max}px, less than the ${travel}px travel`);

    // The block moves together: every part by the same distance, 1:1.
    for (const top of [1, 13, Math.round(travel / 2)]) {
      const moved = (await at(cards, top)).map((value, index) => rest[index] - value);
      if (moved.some((distance) => Math.abs(distance - top) > 0.5)) {
        throw new Error(`Chrome did not move as one block at ${top}px: ${JSON.stringify(moved)}`);
      }
    }
    // Fully scrolled: the tabs pin under the app nav and stay tappable.
    await at(cards, max);
    const pinned = tabs.getBoundingClientRect();
    if (Math.abs(pinned.top - navBottom) > 0.5) throw new Error(`Tabs did not pin under the app nav: ${pinned.top} vs ${navBottom}`);
    const hit = document.elementFromPoint(pinned.left + pinned.width / 2, pinned.top + pinned.height / 2);
    if (!hit || !tabs.contains(hit)) throw new Error(`Pinned tabs are covered by ${hit?.outerHTML.slice(0, 80)}`);
    const sliding = parts.filter((part) => part.getAttribute("data-mobile-chrome") === "slide");
    if (sliding.some((part) => !part.inert)) throw new Error("Off-screen chrome still takes input");
    // A failed-move alert pins with the tabs: visible and usable at any scroll.
    for (const alert of document.querySelectorAll<HTMLElement>('[aria-label="Board columns"] ~ [role="alert"]')) {
      const box = alert.getBoundingClientRect();
      const covered = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (box.top < pinned.bottom - 0.5 || alert.closest("[inert]") || !covered || !alert.contains(covered)) {
        throw new Error(`Move error hidden or inert with the chrome off: top ${box.top}, tabs bottom ${pinned.bottom}`);
      }
    }

    // A background column's scroll leaves the active column's chrome alone.
    await at(cards, 0);
    const background = [...document.querySelectorAll<HTMLElement>("[data-board-scroll]")].find(
      (other) => other !== cards && other.scrollHeight - other.clientHeight > 20,
    );
    if (background) {
      const backgroundTop = background.scrollTop;
      const after = await at(background, backgroundTop + 20);
      background.scrollTop = backgroundTop;
      if (after.some((value, index) => Math.abs(value - rest[index]) > 0.5)) {
        throw new Error("Scrolling a background column moved the chrome");
      }
    }

    // Back at the top nothing carries a transform or inert state.
    await at(cards, 0);
    if (parts.some((part) => part.style.transform !== "" || part.inert)) throw new Error("Chrome kept state at rest");
    return { travel, max, navBottom, pinnedTop: pinned.top };
  } finally {
    cards.scrollTop = saved;
  }
}
