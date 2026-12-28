/**
 * TASK-3300: the desktop avatar app (Tauri, desktop/avatar-overlay) loads
 * `/avatar?desktop=1[&bot=<slug>]` in a transparent, frameless window. In that
 * mode the page draws only the avatar on a see-through background: no app
 * chrome, studio, subtitles or composer. The chat's voice engine still runs
 * (hidden) so the avatar speaks and lip-syncs the bot's replies.
 *
 * Read once at load; the shown bot then switches in place (desktopChooseBot).
 */

import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

function readParams(): URLSearchParams | null {
  try {
    return typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
  } catch {
    return null;
  }
}

const params = readParams();

export const DESKTOP_AVATAR: boolean =
  params?.get("desktop") === "1" && typeof window !== "undefined" && window.location.pathname === "/avatar";

/** Bot the desktop window follows, or null to follow the app's selected bot. */
let desktopBot: string | null = DESKTOP_AVATAR ? params?.get("bot") || readDevicePreference(DEVICE_PREF_KEYS.desktopAvatarBot) : null;
const botListeners = new Set<() => void>();

/** Bot shown in the desktop window (null outside it). */
export function getDesktopAvatarBot(): string | null {
  return desktopBot;
}

export function subscribeDesktopAvatarBot(listener: () => void): () => void {
  botListeners.add(listener);
  return () => botListeners.delete(listener);
}

/**
 * Show another bot in the desktop window, remembered for next start. Switches
 * in place: the loaded model stays (the model is a window setting, not the
 * bot's), only chat and voice move to the new bot.
 */
export function desktopChooseBot(slug: string): void {
  if (!DESKTOP_AVATAR || !slug || slug === desktopBot) return;
  writeDevicePreference(DEVICE_PREF_KEYS.desktopAvatarBot, slug);
  desktopBot = slug;
  botListeners.forEach((l) => l());
}

if (DESKTOP_AVATAR && typeof document !== "undefined") {
  document.documentElement.setAttribute("data-desktop-avatar", "");
}

/** Marks something that must take clicks even where the avatar isn't drawn. */
export const DESKTOP_HIT = "data-desktop-hit";

/** Set the mask cells an on-screen box covers. */
export function markBox(bits: number[], cols: number, rows: number, box: { left: number; top: number; right: number; bottom: number }, width: number, height: number): void {
  if (!(width > 0 && height > 0)) return;
  const c1 = Math.min(cols, Math.ceil((box.right / width) * cols));
  const r1 = Math.min(rows, Math.ceil((box.bottom / height) * rows));
  for (let r = Math.max(0, Math.floor((box.top / height) * rows)); r < r1; r++) {
    for (let c = Math.max(0, Math.floor((box.left / width) * cols)); c < c1; c++) bits[r * cols + c] = 1;
  }
}

const MASK_COLS = 48;
const MASK_ROWS = 72;
const MASK_EVERY_MS = 100;

export type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** The desktop app's command bridge, present only inside its window. */
export function desktopInvoke(): TauriInvoke | null {
  if (!DESKTOP_AVATAR) return null;
  const w = window as unknown as { __TAURI__?: { core?: { invoke?: TauriInvoke } } };
  return w.__TAURI__?.core?.invoke ?? null;
}

/** TASK-3635: a line in the desktop app's avatar.log (older apps ignore it). */
function desktopDiag(msg: string): void {
  void desktopInvoke()?.("diag", { msg })?.catch(() => {});
}

/**
 * TASK-4490: whether the desktop app has hidden its window. The page goes on
 * for calls, voice and bot control, and only stops drawing. Null in a browser
 * and in apps that can't hide it.
 */
let avatarHidden: boolean | null = null;
const hiddenListeners = new Set<() => void>();
function setAvatarHidden(hidden: boolean): void {
  avatarHidden = hidden;
  hiddenListeners.forEach((l) => l());
}

/** Asks the app once, and hears from it from then on. */
export async function followAvatarHidden(invoke: TauriInvoke | null = desktopInvoke()): Promise<void> {
  if (!invoke) return;
  let told = false;
  (window as unknown as { __setHidden?: (hidden: boolean) => void }).__setHidden = (hidden) => {
    told = true;
    setAvatarHidden(hidden);
  };
  const hidden = await invoke("avatar_hidden").catch(() => null);
  if (typeof hidden === "boolean" && !told) setAvatarHidden(hidden);
}
void followAvatarHidden();

export function useAvatarHidden(): boolean | null {
  return useSyncExternalStore(
    (listener) => { hiddenListeners.add(listener); return () => { hiddenListeners.delete(listener); }; },
    () => avatarHidden,
    () => null,
  );
}

/**
 * Nobody is waiting on this page while it can't be seen. Never true of the
 * desktop avatar: hidden, it still takes calls and bots' requests.
 */
export function pageIdle(): boolean {
  return !DESKTOP_AVATAR && typeof document !== "undefined" && document.visibilityState === "hidden";
}

/** Ask the desktop app to do something (drag, resize, hide, quit); a no-op in a browser. */
export function desktopCommand(cmd: "start_drag" | "start_resize" | "hide_avatar" | "quit"): void {
  // Drag and resize go through Tauri's own window plugin, which runs them on
  // the window's UI thread while the button is still down; the app command
  // is the fallback, and the only way to resize on a Mac.
  if ((cmd === "start_drag" || cmd === "start_resize") && DESKTOP_AVATAR) {
    const w = window as unknown as {
      __TAURI__?: { window?: { getCurrentWindow?: () => {
        startDragging: () => Promise<void>;
        startResizeDragging: (dir: string) => Promise<void>;
      } } };
    };
    const win = w.__TAURI__?.window?.getCurrentWindow?.();
    if (win) {
      const t0 = performance.now();
      const run = cmd === "start_drag" ? win.startDragging() : win.startResizeDragging("SouthEast");
      void run.then(() => desktopDiag(`${cmd} ok ${Math.round(performance.now() - t0)}ms`), (e) => {
        console.warn(`desktop ${cmd} failed`, e);
        desktopDiag(`${cmd} failed ${Math.round(performance.now() - t0)}ms: ${String(e)}`);
        void desktopInvoke()?.(cmd)?.catch(() => {});
      });
      return;
    }
  }
  if (cmd === "start_resize") return;
  void desktopInvoke()?.(cmd)?.catch(() => {});
}

/** Open this bot's chat in the default browser (desktop app only). */
export function desktopOpenChat(bot: string): void {
  void desktopInvoke()?.("open_chat", { bot })?.catch(() => {});
}

/** BawtHub servers this desktop app has used, most recent (current) first. */
export async function desktopServers(): Promise<string[]> {
  const list = await desktopInvoke()?.("get_servers").catch(() => null);
  return Array.isArray(list) ? list.filter((s): s is string => typeof s === "string") : [];
}

/** Switch the desktop window to another server; rejects with a reason. */
export async function desktopSetServer(url: string): Promise<void> {
  const invoke = desktopInvoke();
  if (!invoke) return;
  await invoke("set_server", { url });
}

/**
 * TASK-3949: a page shown instead of the avatar (sign-in, an error) asks the
 * desktop app for an ordinary title bar, so the window can be moved and closed
 * and stops covering other apps. The app drops it once an avatar is drawn.
 * Such a page also keeps its normal background: only the avatar is drawn
 * straight onto the desktop, and text there can't be read.
 * `stuck`: only the user can get past it, so the app shows a hidden window.
 */
export function useDesktopFrame(on = true, stuck = false): void {
  useLayoutEffect(() => {
    if (!on || !DESKTOP_AVATAR) return;
    void desktopInvoke()?.("needs_frame", { stuck })?.catch(() => {});
    // An avatar shown before this page left its outline behind; without it the
    // whole window takes clicks.
    void desktopInvoke()?.("set_mask", { cols: 0, rows: 0, bits: [] })?.catch(() => {});
    solidPages += 1;
    document.documentElement.toggleAttribute("data-desktop-solid", true);
    return () => {
      solidPages -= 1;
      document.documentElement.toggleAttribute("data-desktop-solid", solidPages > 0);
    };
  }, [on, stuck]);
}
let solidPages = 0;

export type BrowserSignIn = () => Promise<void>;

/** What the desktop app offers for signing in; null until known, and outside it. */
export function useDesktopSignIn(): BrowserSignIn | null {
  const [can, setCan] = useState(false);
  useEffect(() => {
    let active = true;
    // Apps from before browser sign-in don't have the command and reject it.
    void desktopInvoke()?.("can_browser_sign_in").then((yes) => { if (active) setCan(yes === true); }, () => {});
    return () => { active = false; };
  }, []);
  // The app stores the session and reloads this window itself.
  return can ? async () => { await desktopInvoke()?.("browser_sign_in"); } : null;
}

/**
 * TASK-4110: something drawn over the avatar that isn't part of her (the name
 * halo) must not take clicks. While `held`, whoever draws it calls `read` once
 * a frame, after the avatar and before the extra.
 */
export const desktopMask: { held: boolean; read: (now: number) => void } = { held: false, read: () => {} };

/**
 * Report where the avatar is drawn (a coarse alpha mask) so the desktop app
 * passes clicks through everywhere else, and let a press on the model drag
 * the window. Only inside the desktop app. Returns a cleanup.
 */
export function startDesktopShellReporter(canvas: HTMLCanvasElement): () => void {
  const invoke = desktopInvoke();
  if (!invoke) return () => {};
  const probe = document.createElement("canvas");
  probe.width = MASK_COLS;
  probe.height = MASK_ROWS;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  let raf = 0;
  let last = 0;
  let sent = "";
  // TASK-3648: a held press (slider drag, orbit) keeps the window interactive
  // anyway, so skip the readback then. drawImage from the WebGL canvas is a
  // synchronous GPU readback in WebView2; doing it mid-drag slowed the model
  // to a crawl in the desktop app only. Log the frame gap seen during a press
  // so a remaining slowdown shows in avatar.log.
  let held = false;
  let heldFrames = 0;
  let heldStart = 0;
  const onDown = () => { held = true; heldFrames = 0; heldStart = performance.now(); };
  const onUp = () => {
    if (!held) return;
    held = false;
    const ms = performance.now() - heldStart;
    if (ms > 500 && heldFrames > 0) desktopDiag(`press ${Math.round(ms)}ms, ${Math.round(ms / heldFrames)}ms/frame`);
  };
  window.addEventListener("pointerdown", onDown, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onUp, true);
  // Animation-frame readback of the rendered canvas, not data polling.
  const tick = (t: number) => {
    raf = requestAnimationFrame(tick);
    if (held) heldFrames++;
    if (!desktopMask.held) read(t);
  };
  const read = (t: number) => {
    if (held || avatarHidden) return;
    if (solidPages > 0) { sent = ""; return; }
    if (!ctx || t - last < MASK_EVERY_MS) return;
    last = t;
    ctx.clearRect(0, 0, MASK_COLS, MASK_ROWS);
    ctx.drawImage(canvas, 0, 0, MASK_COLS, MASK_ROWS);
    const data = ctx.getImageData(0, 0, MASK_COLS, MASK_ROWS).data;
    const bits = new Array<number>(MASK_COLS * MASK_ROWS);
    for (let i = 0; i < bits.length; i++) bits[i] = data[i * 4 + 3] > 24 ? 1 : 0;
    for (const el of document.querySelectorAll(`[${DESKTOP_HIT}]`)) {
      markBox(bits, MASK_COLS, MASK_ROWS, el.getBoundingClientRect(), window.innerWidth, window.innerHeight);
    }
    // TASK-3635: send only a changed mask. Ten 3,456-cell IPC calls a second
    // can queue ahead of a title-bar press, so its drag arrives after the
    // button is up and the window doesn't move.
    const key = bits.join("");
    if (key === sent) return;
    sent = key;
    void invoke("set_mask", { cols: MASK_COLS, rows: MASK_ROWS, bits }).catch((e) => console.warn("desktop set_mask failed", e));
  };
  desktopMask.read = read;
  raf = requestAnimationFrame(tick);
  // Pressing on the model rotates it; only the hover title bar drags the window.
  return () => {
    cancelAnimationFrame(raf);
    if (desktopMask.read === read) desktopMask.read = () => {};
    window.removeEventListener("pointerdown", onDown, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onUp, true);
  };
}
