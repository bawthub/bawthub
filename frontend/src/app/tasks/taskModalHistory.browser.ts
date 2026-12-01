// Run on dev Vite, from any page, with non-GET /api requests blocked:
// await (await import('/src/app/tasks/taskModalHistory.browser.ts')).runTaskModalHistoryBrowserTests()
//
// TASK-1616 F9: the task popup in the URL, mounted for real. The board loads in
// a same-origin iframe, so its router, history and popup are the iframe's own
// and the page you run this from is left alone. Each check opens a task from
// the board, lets the board's search write its query while the popup is open,
// and leaves the popup (Back, Escape, or a reload then Escape). Afterwards the
// board must be on the entry it was opened from, holding that query. The
// searches write only the URL (search is not a saved board preference).

type Frame = { win: Window & typeof globalThis; doc: Document };

const SEARCH = 'input[placeholder="Search tasks"]';
const DIALOG = '[role="dialog"][aria-modal="true"]';

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function until<T>(read: () => T | null | undefined | false, what: string, ms = 15000): Promise<T> {
  const deadline = performance.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const params = ({ win }: Frame) => new URLSearchParams(win.location.search);
const historyIndex = ({ win }: Frame) => (win.history.state as { idx?: number } | null)?.idx ?? null;
/** The task popup, once it shows its task. Not the user gate, also a modal dialog, which a load shows first. */
const dialog = ({ doc }: Frame) =>
  [...doc.querySelectorAll(DIALOG)].find((el) => /^TASK-\d+/.test(el.textContent?.trim() ?? "")) ?? null;
/** Two painted frames: React has rendered what the last event wrote, as before any real next key or click. */
const settle = ({ win }: Frame) =>
  new Promise<void>((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())));

/** Type into the board's search the way a user does: React sees one input event. */
function typeSearch({ win, doc }: Frame, text: string) {
  const input = doc.querySelector<HTMLInputElement>(SEARCH);
  check(input, "board search field missing");
  const setValue = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
  setValue?.call(input, text);
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
}

/**
 * The iframe's current window and document, read on every access: a load
 * event can belong to the about:blank document or the one before a reload, so
 * nothing here holds on to one document.
 */
function liveFrame(iframe: HTMLIFrameElement): Frame {
  return {
    get win() {
      const win = iframe.contentWindow;
      check(win, "board frame has no window");
      return win as Window & typeof globalThis;
    },
    get doc() {
      const doc = iframe.contentDocument;
      check(doc, "board frame has no document");
      return doc;
    },
  };
}

/**
 * Load the board. Dev Vite now and then fails a module load, and the app
 * shows its error page ("hit a snag"); that is the dev server, not the
 * popup, so the load is retried a couple of times.
 */
async function loadBoard(iframe: HTMLIFrameElement, search: string): Promise<Frame> {
  const frame = liveFrame(iframe);
  for (let attempt = 1; ; attempt++) {
    const before = iframe.contentDocument;
    iframe.src = `/tasks/board${search}`;
    if ((await boardReady(frame, before)) === "ready") return frame;
    if (attempt === 3) throw new Error("dev server failed the board's module loads 3 times");
  }
}

/** A new document (not `before`) showing the board's search and cards, or the app's error page. */
async function boardReady(frame: Frame, before: Document | null): Promise<"ready" | "snag"> {
  return until(() => {
    if (frame.doc === before) return null;
    if (frame.doc.querySelector(SEARCH) && frame.doc.querySelector('button[aria-label^="TASK-"]')) return "ready";
    return frame.doc.body?.innerText.includes("hit a snag") ? "snag" : null;
  }, "board cards");
}

/** Open the first card's popup and wait for its URL entry. Returns the task's ref in the URL. */
async function openFirstTask(frame: Frame): Promise<string> {
  const card = frame.doc.querySelector<HTMLButtonElement>('button[aria-label^="TASK-"]');
  check(card, "no board card to open");
  card.click();
  await until(() => dialog(frame), "the task popup");
  return until(() => params(frame).get("taskModal"), "?taskModal in the URL");
}

/** The TASK-N refs of the board's first two cards. */
function firstTwoCardRefs({ doc }: Frame): [string, string] {
  const refs = [...doc.querySelectorAll<HTMLButtonElement>('button[aria-label^="TASK-"]')]
    .map((card) => card.getAttribute("aria-label")?.match(/^TASK-\d+/)?.[0])
    .filter((ref): ref is string => !!ref);
  const unique = [...new Set(refs)];
  check(unique.length >= 2, "the board needs two cards to stack popups");
  return [unique[0], unique[1]];
}

/** The popup showing `ref` (not one whose ref merely starts with it). */
const dialogFor = (frame: Frame, ref: string) =>
  new RegExp(`^${ref}(?!\\d)`).test(dialog(frame)?.textContent?.trim() ?? "");

/** Open a second popup over the first, as a link inside the popup does: the board card under it. */
async function stackTask(frame: Frame, ref: string) {
  const card = [...frame.doc.querySelectorAll<HTMLButtonElement>('button[aria-label^="TASK-"]')].find(
    (button) => button.getAttribute("aria-label")?.match(/^TASK-\d+/)?.[0] === ref,
  );
  check(card, `no board card for ${ref}`);
  card.click();
  await until(() => params(frame).get("taskModal") === ref && dialogFor(frame, ref), `the stacked ${ref} popup`);
}

async function expectBackOnBoard(frame: Frame, label: string, pageIndex: number, query: string) {
  await until(() => !params(frame).has("taskModal") && !dialog(frame), `${label}: the popup to close`);
  // Settle: a replace on landing runs right after the close.
  await until(() => params(frame).get("q") === query, `${label}: ?q=${query} on the board, got ${frame.win.location.search}`, 3000);
  check(historyIndex(frame) === pageIndex, `${label}: closed at history idx ${historyIndex(frame)}, opened over ${pageIndex}`);
}

export async function runTaskModalHistoryBrowserTests() {
  const iframe = document.createElement("iframe");
  iframe.title = "task popup history test";
  iframe.style.cssText = "position:fixed;left:0;top:0;width:1280px;height:800px;z-index:2147483647;background:#020617;border:0";
  document.body.append(iframe);
  const results: string[] = [];
  try {
    // 1. A board write while the popup is open, then browser Back: Back lands
    //    on the board entry and that entry keeps the board's query.
    {
      const frame = await loadBoard(iframe, "");
      const pageIndex = historyIndex(frame);
      check(pageIndex !== null, "no router history index");
      await openFirstTask(frame);
      typeSearch(frame, "f9-back");
      await until(() => params(frame).get("q") === "f9-back", "the board's search in the URL");
      await settle(frame);
      check(params(frame).has("taskModal") && dialog(frame), "the board's search closed the popup");
      frame.win.history.back();
      await expectBackOnBoard(frame, "Back after a board write", pageIndex, "f9-back");
      results.push("back keeps the board's query");
    }

    // 2. The same without the Navigation API (Safari before 26.2, Firefox
    //    before 147), and Back straight after the write, in the same task:
    //    the router has not rendered the write, so only the popup's own
    //    record of the history write can keep the query.
    {
      const frame = await loadBoard(iframe, "");
      const pageIndex = historyIndex(frame);
      check(pageIndex !== null, "no router history index");
      Object.defineProperty(frame.win, "navigation", { value: undefined, configurable: true });
      check((frame.win as { navigation?: unknown }).navigation === undefined, "could not hide the Navigation API");
      await openFirstTask(frame);
      typeSearch(frame, "f9-fast");
      check(params(frame).get("q") === "f9-fast", `the board's search did not write the URL: ${frame.win.location.search}`);
      frame.win.history.back();
      await expectBackOnBoard(frame, "Back straight after a write, no Navigation API", pageIndex, "f9-fast");
      results.push("no Navigation API: back straight after a write keeps the query");
    }

    // 3. A board write from a render before the popup's URL push (an event
    //    that lands right after it) must keep ?taskModal, not close the popup.
    {
      const frame = await loadBoard(iframe, "");
      const pageIndex = historyIndex(frame);
      check(pageIndex !== null, "no router history index");
      const history = frame.win.history;
      const push = history.pushState;
      history.pushState = function (...args: Parameters<History["pushState"]>) {
        history.pushState = push;
        push.apply(history, args);
        // Synchronously, before the board re-renders with the new URL.
        typeSearch(frame, "f9-stale");
      };
      try {
        await openFirstTask(frame);
      } finally {
        history.pushState = push;
      }
      await until(() => params(frame).get("q") === "f9-stale", "the stale search write");
      await new Promise((resolve) => setTimeout(resolve, 300));
      check(params(frame).has("taskModal"), `a stale board write dropped ?taskModal: ${frame.win.location.search}`);
      check(dialog(frame), "a stale board write closed the popup");
      frame.doc.dispatchEvent(new frame.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await expectBackOnBoard(frame, "Escape after a stale write", pageIndex, "f9-stale");
      results.push("a stale board write keeps the popup");
    }

    // 4. Reload with the popup open, then Escape: back to the board entry,
    //    with no extra entry left behind by the reload.
    {
      const frame = await loadBoard(iframe, "");
      const pageIndex = historyIndex(frame);
      check(pageIndex !== null, "no router history index");
      await openFirstTask(frame);
      typeSearch(frame, "f9-reload");
      await until(() => params(frame).get("q") === "f9-reload", "the board's search in the URL");
      await settle(frame);
      const length = frame.win.history.length;
      // The search matches no card, so wait for the popup, not the cards.
      // Like a board load, a reload the dev server fails is retried.
      for (let attempt = 1; ; attempt++) {
        const before = frame.doc;
        frame.win.location.reload();
        const loaded = await until(() => {
          if (frame.doc === before) return null;
          if (dialog(frame)) return "ready";
          return frame.doc.body?.innerText.includes("hit a snag") ? "snag" : null;
        }, "the popup after the reload");
        if (loaded === "ready") break;
        if (attempt === 3) throw new Error("dev server failed the reload's module loads 3 times");
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
      check(frame.win.history.length === length, `the reload added history: ${length} -> ${frame.win.history.length}`);
      frame.doc.dispatchEvent(new frame.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await expectBackOnBoard(frame, "Escape after a reload", pageIndex, "f9-reload");
      results.push("reload then Escape returns to the board");
    }

    // 5. Stacked popups: a board write while the second popup is open, Back
    //    to the first popup, then Escape. The board entry keeps the query
    //    written on the second popup's entry, not the first popup's older one.
    {
      const frame = await loadBoard(iframe, "");
      const pageIndex = historyIndex(frame);
      check(pageIndex !== null, "no router history index");
      const [first, second] = firstTwoCardRefs(frame);
      await openFirstTask(frame);
      // The URL names the task by id until it loads, then by TASK-N.
      await until(() => params(frame).get("taskModal") === first && dialogFor(frame, first), `the ${first} popup`);
      await stackTask(frame, second);
      typeSearch(frame, "f9-stack");
      await until(() => params(frame).get("q") === "f9-stack", "the board's search in the URL");
      await settle(frame);
      frame.win.history.back();
      await until(() => params(frame).get("taskModal") === first && dialogFor(frame, first), `Back to the ${first} popup`);
      await settle(frame);
      frame.doc.dispatchEvent(new frame.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await expectBackOnBoard(frame, "Escape after Back between stacked popups", pageIndex, "f9-stack");
      results.push("stacked popups: Back then Escape keeps the newest query");
    }

    // 6. The same from a pasted popup link (the popup's entry is the page's,
    //    so closing strips it in place), without the Navigation API.
    {
      const board = await loadBoard(iframe, "");
      const [first, second] = firstTwoCardRefs(board);
      const frame = await loadBoard(iframe, `?taskModal=${first}`);
      const pageIndex = historyIndex(frame);
      check(pageIndex !== null, "no router history index");
      Object.defineProperty(frame.win, "navigation", { value: undefined, configurable: true });
      await until(() => dialogFor(frame, first), `the ${first} popup from the link`);
      await stackTask(frame, second);
      typeSearch(frame, "f9-link-stack");
      await until(() => params(frame).get("q") === "f9-link-stack", "the board's search in the URL");
      await settle(frame);
      frame.win.history.back();
      await until(() => params(frame).get("taskModal") === first && dialogFor(frame, first), `Back to the ${first} popup`);
      await settle(frame);
      frame.doc.dispatchEvent(new frame.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await expectBackOnBoard(frame, "Escape after Back between stacked popups from a link", pageIndex, "f9-link-stack");
      results.push("stacked popups from a link: Back then Escape keeps the newest query");
    }
    return results;
  } finally {
    iframe.remove();
  }
}
