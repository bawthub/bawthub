// Where the menu bar, the header controls and live notices sit on a real page.
// Run: node scripts/browser-checks/run.mjs page-chrome
import React from "react";
import { createRoot } from "react-dom/client";
import { useNotificationStore as store } from "@/lib/notifications/useNotificationStore";
import { PopupShell } from "@/lib/ui/PopupShell";
import { useMoreRoom } from "./system/opsStripVisibility";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
const near = (a: number, b: number, by = 1) => Math.abs(a - b) <= by;
const relay = (id: string) => store.getState().notify(`message ${id}`, {
  dedupeKey: id, replace: true, durationMs: 60_000, relay: { from: "alpha", to: "beta", phase: "working" },
});
const pills = () => [...document.querySelectorAll<HTMLElement>(".event-ticker > li")].map((pill) => pill.getBoundingClientRect());
/** The space the pills take together. */
const row = () => ({ left: Math.min(...pills().map((p) => p.left)), right: Math.max(...pills().map((p) => p.right)) });
const centred = () => near((row().left + row().right) / 2, window.innerWidth / 2, 2);
const foldMenus = async (active: boolean) => {
  useMoreRoom.getState().setActive(active);
  await wait(500);
};

export async function verifyPageChrome() {
  const width = window.innerWidth;
  const phone = width < 640;
  const checks: Record<string, boolean> = {};
  const nav = () => box("[data-app-primary-nav]");
  const header = () => box("[data-app-header-controls]");
  store.setState({ notifications: [], relayQuietUntil: 0 });
  await wait(300);
  try {
    checks["the menu reaches the screen's right edge"] = near(nav().right, width);
    checks["the header is exactly as tall as the menu"] = phone || near(header().bottom, box(".app-primary-nav").bottom, 0.1);
    checks["the page can't be scrolled sideways"] = document.documentElement.scrollWidth <= width;

    relay("one");
    await wait(800);
    checks["one notice sits centred on the menu bar"] = pills().length === 1 && centred() && pills()[0].top < nav().bottom;
    checks["it clears the header controls"] = phone || row().right <= header().left;
    for (const id of ["two", "three", "four", "five", "six", "seven", "eight"]) relay(id);
    await wait(800);
    checks["eight notices still fit the screen, centred"] = pills().length > 0 && centred() && row().left >= 0 && row().right <= width;
    checks["eight notices still clear the header controls"] = phone || row().right <= header().left;

    // A popup: on phones notices move below its header, on wide screens under the popup.
    store.setState({ notifications: [] });
    relay("behind");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    root.render(<PopupShell label="Example" onClose={() => {}}>Text</PopupShell>);
    await wait(800);
    const pill = pills()[0];
    checks["a popup's header stays clear of notices"] = !!pill && pill.bottom <= window.innerHeight
      && (phone ? pill.top > window.innerHeight / 2 : !document.elementFromPoint(pill.left + pill.width / 2, pill.top + pill.height / 2)?.closest(".event-ticker"));
    root.unmount();
    host.remove();
    await wait(300);

    // More room folds both menus, which frees the top edge for what is pinned under it.
    const cover = () => {
      const probe = document.createElement("div");
      probe.style.cssText = "position:fixed;top:0;height:var(--app-nav-cover)";
      document.body.append(probe);
      const { height } = probe.getBoundingClientRect();
      probe.remove();
      return height;
    };
    checks["pages start below the menu"] = cover() > 30;
    await foldMenus(true);
    checks["the folded menu leaves the screen"] = nav().right <= 1;
    checks["and pages use its space"] = cover() === 0;
    // With only the menu folded, the bot bar's corner buttons stay on the top edge.
    document.documentElement.removeAttribute("data-bot-rail-hidden");
    checks["pages stay below the bot bar's corner buttons"] = near(cover(), 44);
    document.documentElement.setAttribute("data-bot-rail-hidden", "");
    await foldMenus(false);
    checks["the menu comes back"] = near(nav().left, 0) && cover() > 30;
  } finally {
    useMoreRoom.getState().setActive(false);
    store.setState({ notifications: [] });
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
