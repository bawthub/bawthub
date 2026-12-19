/**
 * TASK-3300: the desktop avatar app (Tauri, desktop/avatar-overlay) loads
 * `/avatar?desktop=1[&bot=<slug>]` in a transparent, frameless window. In that
 * mode the page draws only the avatar on a see-through background: no app
 * chrome, studio, subtitles or composer. The chat's voice engine still runs
 * (hidden) so the avatar speaks and lip-syncs the bot's replies.
 *
 * Read once at load; the shown bot then switches in place (desktopChooseBot).
 */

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
const BOT_KEY = "bawthub.desktopAvatar.bot";

function rememberedBot(): string | null {
  try {
    return window.localStorage.getItem(BOT_KEY);
  } catch {
    return null;
  }
}

let desktopBot: string | null = DESKTOP_AVATAR ? params?.get("bot") || rememberedBot() : null;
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
  try {
    window.localStorage.setItem(BOT_KEY, slug);
  } catch {
    // Not remembered; this window still switches.
  }
  desktopBot = slug;
  botListeners.forEach((l) => l());
}

if (DESKTOP_AVATAR && typeof document !== "undefined") {
  document.documentElement.setAttribute("data-desktop-avatar", "");
}

const MASK_COLS = 48;
const MASK_ROWS = 72;
const MASK_EVERY_MS = 100;

type TauriInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/** The desktop app's command bridge, present only inside its window. */
function desktopInvoke(): TauriInvoke | null {
  if (!DESKTOP_AVATAR) return null;
  const w = window as unknown as { __TAURI__?: { core?: { invoke?: TauriInvoke } } };
  return w.__TAURI__?.core?.invoke ?? null;
}

/** Ask the desktop app to do something (drag, resize, quit); a no-op in a browser. */
export function desktopCommand(cmd: "start_drag" | "start_resize" | "quit"): void {
  // Drag and resize go through Tauri's own window plugin, which runs them on
  // the window's UI thread while the button is still down; the app command
  // is the fallback.
  if (cmd !== "quit" && DESKTOP_AVATAR) {
    const w = window as unknown as {
      __TAURI__?: { window?: { getCurrentWindow?: () => {
        startDragging: () => Promise<void>;
        startResizeDragging: (dir: string) => Promise<void>;
      } } };
    };
    const win = w.__TAURI__?.window?.getCurrentWindow?.();
    if (win) {
      const run = cmd === "start_drag" ? win.startDragging() : win.startResizeDragging("SouthEast");
      void run.catch(() => {
        if (cmd === "start_drag") void desktopInvoke()?.(cmd)?.catch(() => {});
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
  // Animation-frame readback of the rendered canvas, not data polling.
  const tick = (t: number) => {
    raf = requestAnimationFrame(tick);
    if (!ctx || t - last < MASK_EVERY_MS) return;
    last = t;
    ctx.clearRect(0, 0, MASK_COLS, MASK_ROWS);
    ctx.drawImage(canvas, 0, 0, MASK_COLS, MASK_ROWS);
    const data = ctx.getImageData(0, 0, MASK_COLS, MASK_ROWS).data;
    const bits = new Array<number>(MASK_COLS * MASK_ROWS);
    for (let i = 0; i < bits.length; i++) bits[i] = data[i * 4 + 3] > 24 ? 1 : 0;
    void invoke("set_mask", { cols: MASK_COLS, rows: MASK_ROWS, bits }).catch(() => {});
  };
  raf = requestAnimationFrame(tick);
  // Pressing on the model rotates it; only the hover title bar drags the window.
  return () => cancelAnimationFrame(raf);
}
