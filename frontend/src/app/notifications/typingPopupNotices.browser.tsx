// TASK-4328 regression: on a phone, no notice covers the text box, the messages or
// Close of a popup made for typing; elsewhere nothing changes.
// Run: node scripts/browser-checks/run.mjs typing-popup-notices
import { createRoot } from "react-dom/client";
import { emitAppEvent } from "@/lib/appEvents";
import { useNotificationStore as store } from "@/lib/notifications/useNotificationStore";
import { PopupShell } from "@/lib/ui/PopupShell";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const LONG = "The upload stopped because the connection to the server was lost before the last part arrived, so nothing was saved";

const pills = () => [...document.querySelectorAll<HTMLElement>(".event-ticker > li")].map((el) => el.getBoundingClientRect());
const clear = () => store.setState({ notifications: [], relayQuietUntil: 0 });
const relay = (id: string, failed = false) => store.getState().notify(`message ${id}`, {
  dedupeKey: id, replace: true, durationMs: 60_000, tone: failed ? "error" : "info",
  relay: { from: "alpha", to: "beta", phase: failed ? "failed" : "working" },
});
const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
/** What an open keyboard does: the visible area gets shorter, the page doesn't. */
const shrinkVisibleArea = (height: number) => {
  Object.defineProperty(window.visualViewport!, "height", { configurable: true, value: height });
  window.visualViewport!.dispatchEvent(new Event("resize"));
};
const restoreVisibleArea = () => {
  delete (window.visualViewport as { height?: number }).height;
  window.visualViewport!.dispatchEvent(new Event("resize"));
};

/** From run.mjs: a real window height (null = the usual one) and safe-area edges. */
const setScreen = (height: number | null, edges: { top?: number; bottom?: number }) =>
  (window as unknown as { __setScreen: (height: number | null, edges: object) => Promise<void> }).__setScreen(height, edges);

const notices: Record<string, () => void> = {
  "a plain error": () => { store.getState().notify(LONG, { tone: "error" }); },
  "a short notice": () => { store.getState().notify("Reconnecting…", { tone: "warning" }); },
  "a titled error with a button": () => { store.getState().notify(LONG, { title: LONG, tone: "error", action: { label: "Copy my text", onClick: () => {} } }); },
  "two at once": () => {
    store.getState().notify(LONG, { tone: "error" });
    store.getState().notify(LONG, { title: "Couldn't save", tone: "error" });
  },
};

export async function verifyTypingPopupNotices() {
  const phone = window.innerWidth < 640;
  const checks: Record<string, boolean> = {};
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const show = async (keyboardViewport: boolean) => {
    root.render(
      <PopupShell key={String(keyboardViewport)} label="Reply" onClose={() => {}} presentation="fullscreen" keyboardViewport={keyboardViewport}>
        {/* Quick reply's own title row, which tightens on a short screen. */}
        <div className="flex min-h-0 flex-1 flex-col [container-type:size]">
          <div data-check="title" className="flex flex-none items-center justify-between px-3 py-2.5 [@container(max-height:260px)]:py-1">
            <span>Walker</span><button type="button" data-check="close" className="h-8 w-8">x</button>
          </div>
          <div data-check="messages" className="min-h-0 flex-1" />
          <textarea data-check="box" className="h-16 flex-none" />
        </div>
      </PopupShell>,
    );
    await wait(200);
  };
  const part = (name: string) => document.querySelector(`[data-check="${name}"]`)!.getBoundingClientRect();
  try {
    clear();
    relay("before");
    await wait(100);
    checks["a bot message shows with no popup open"] = pills().length === 1;

    await show(true);
    checks["opening it clears bot messages on a phone only"] = pills().length === (phone ? 0 : 1);
    relay("during");
    relay("failed", true);
    await wait(100);
    checks["new bot messages show only off a phone"] = phone ? pills().length === 0 : pills().length > 0;
    checks["the log has them all"] = ["during", "failed"].every((id) => store.getState().history.some((e) => e.dedupeKey === id));

    // The keyboard can leave very little: 260px is where the title row tightens.
    // Without one, the phone's own edges come off a short window as well.
    const full = window.innerHeight;
    const screens = [
      { height: full, room: full },
      ...(phone ? [
        { height: 261, room: 261 }, { height: 260, room: 260 }, { height: 200, room: 200 },
        { height: 328, room: 261, edges: { top: 47, bottom: 20 } },
        { height: 317, room: 250, edges: { top: 47, bottom: 20 } },
      ] : []),
    ];
    for (const { height, room, edges } of screens) {
      if (edges) {
        restoreVisibleArea();
        root.render(null);
        await setScreen(height, edges);
        await wait(200);
        await show(true);
        checks[`${height}px screen: the title row has ${room}px to go by`] = part("title").top === edges.top
          && part("title").height === (room > 260 ? 52 : 40);
      } else if (height !== full) shrinkVisibleArea(height);
      const top = (edges?.top ?? 0) + (room > 260 ? 4 : 0);
      const tallest = room > 260 ? 48 : 40;
      for (const [name, send] of Object.entries(notices)) {
        clear();
        send();
        await wait(300);
        const shown = pills();
        const at = `${name} at ${height}px`;
        checks[`${at}: shows`] = shown.length > 0;
        if (!phone) continue;
        checks[`${at}: covers no text box, message or Close`] = shown.every((pill) =>
          ["box", "messages", "close"].every((other) => !overlaps(pill, part(other))));
        checks[`${at}: 8px in, ${top}px down, at most ${tallest}px tall`] =
          shown[0].left === 8 && shown.every((pill) => pill.top === top && pill.height <= tallest);
        checks[`${at}: no line of text is cut through`] = [...document.querySelectorAll<HTMLElement>(".event-ticker > li button:first-child > span")]
          .every((text) => text.getBoundingClientRect().height <= text.closest("li")!.clientHeight);
      }
      if (phone) checks[`two at once fold into a count at ${height}px`] = pills().length === 1 && !!document.querySelector(".event-ticker")?.textContent?.includes("+1");
    }
    restoreVisibleArea();
    if (phone) await setScreen(null, {});

    // Any other popup keeps its notices at the bottom edge on a phone.
    await show(false);
    clear();
    relay("other");
    await wait(200);
    checks["another popup still shows bot messages"] = pills().length === 1;
    if (phone) checks["at the bottom edge"] = pills()[0].top > window.innerHeight / 2;

    root.render(null);
    await wait(200);
    checks["back to the menu bar after closing"] = pills().length === 1 && pills()[0].top < 60;

    // The event log's title row stays on one line with every live notice an error.
    clear();
    for (let i = 0; i < 5; i++) store.getState().notify(`error ${i}`, { tone: "error", durationMs: 60_000 });
    emitAppEvent("app:open-event-log");
    await wait(300);
    const row = document.querySelector('[aria-label="Close event log"]')!.parentElement!;
    checks["the event log's title row is one line and fits"] = row.textContent!.includes("5 errors")
      && row.getBoundingClientRect().height === 44 && row.scrollWidth <= row.clientWidth;
  } finally {
    restoreVisibleArea();
    root.unmount();
    clear();
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
