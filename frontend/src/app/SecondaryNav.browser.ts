// Run on a scrollable dashboard page (e.g. /tasks) in a <=899px viewport:
// await (await import('/src/app/SecondaryNav.browser.ts')).runSecondaryNavBrowserTests()
// DOM-only fixture: no task writes or backend calls.
//
// TASK-1491: the second menu slides off 1:1 with page scrolling, by transform
// only, and any sticky bar under it follows it up. TASK-1514: the section bar
// (tabs and page controls together) is the one element that slides.
export async function runSecondaryNavBrowserTests() {
  const scroll = document.querySelector<HTMLElement>(".app-scroll-container");
  const page = scroll?.firstElementChild as HTMLElement | null;
  const slides = document.querySelectorAll<HTMLElement>('[data-mobile-chrome="slide"]');
  const nav = slides[0];
  const sticky = document.querySelector<HTMLElement>('[data-mobile-chrome="sticky"]');
  if (!scroll || !page || !nav || window.innerWidth >= 900) {
    throw new Error("Open a dashboard page with a second menu at a mobile viewport");
  }
  if (slides.length !== 1) throw new Error(`Expected one sliding section bar, found ${slides.length}`);
  const saved = {
    top: scroll.scrollTop,
    height: page.style.height,
    minHeight: page.style.minHeight,
    overflow: page.style.overflow,
  };
  const frames = async (count = 2) => {
    for (let index = 0; index < count; index++) await new Promise(requestAnimationFrame);
  };
  const at = async (top: number) => {
    scroll.scrollTop = top;
    await frames();
    return {
      top: scroll.scrollTop,
      nav: nav.getBoundingClientRect().top,
      sticky: sticky?.getBoundingClientRect().top ?? null,
      inert: nav.inert,
      transform: nav.style.transform,
    };
  };
  try {
    const rest = await at(0);
    const height = nav.offsetHeight;
    if (rest.transform !== "" || rest.inert) throw new Error(`The resting menu carries chrome state: ${JSON.stringify(rest)}`);
    if (height <= 0) throw new Error("The second menu is not initially visible");

    // No threshold: every pixel scrolled moves the menu one pixel.
    for (const top of [1, 7, 30]) {
      const step = await at(top);
      if (Math.abs(rest.nav - step.nav - top) > 0.5) throw new Error(`Menu did not move 1:1 at ${top}px: ${JSON.stringify(step)}`);
      if (rest.sticky !== null && Math.abs(rest.sticky - (step.sticky ?? 0) - top) > 0.5) {
        throw new Error(`Sticky toolbar did not follow the menu at ${top}px: ${JSON.stringify(step)}`);
      }
      if (step.inert) throw new Error(`A partly visible menu went inert at ${top}px`);
    }
    // Past its own height the menu stops and stops taking input.
    const gone = await at(height + 200);
    if (Math.abs(rest.nav - gone.nav - height) > 0.5 || !gone.inert) {
      throw new Error(`Menu did not stop off-screen at its own height: ${JSON.stringify(gone)}`);
    }
    const back = await at(0);
    if (back.transform !== "" || back.inert || Math.abs(back.nav - rest.nav) > 0.5) {
      throw new Error(`Menu did not return at the top: ${JSON.stringify(back)}`);
    }

    // A page with less overflow than the menu's height: the menu moves only as
    // far as the page can scroll, and nothing reflows to shift scrollTop.
    page.style.height = "calc(100dvh + 20px)";
    page.style.minHeight = "0";
    page.style.overflow = "hidden";
    const overflow = scroll.scrollHeight - scroll.clientHeight;
    if (overflow <= 0 || overflow >= height) throw new Error(`Short-page fixture needs 0 < overflow < ${height}, got ${overflow}`);
    const short = await at(overflow);
    if (short.top !== overflow || Math.abs(rest.nav - short.nav - overflow) > 0.5) {
      throw new Error(`Short page moved scrollTop or the menu wrongly: ${JSON.stringify({ overflow, short })}`);
    }
    return { height, rest, gone, overflow, short };
  } finally {
    page.style.height = saved.height;
    page.style.minHeight = saved.minHeight;
    page.style.overflow = saved.overflow;
    scroll.scrollTop = saved.top;
  }
}
