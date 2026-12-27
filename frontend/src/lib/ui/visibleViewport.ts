/**
 * The part of the page a phone actually shows, for anything that sizes itself
 * around the keyboard.
 *
 * Browsers report it in `visualViewport`, except in an iPhone home-screen app
 * (seen on iOS 27.3, on a page with none of our code): once the phone has been
 * turned, before or after the keyboard first shows, iOS counts only the bar
 * above the keys, or the whole screen, and reports 744 or -62 instead of 416.
 * It stays wrong through refocusing, reloading and a quick switch to another
 * app and back, though returning by the app's icon can put it right. No event
 * or API gives the right number or says which it is, so such a reading is
 * replaced by the height last seen with the keyboard up at this width, or by
 * the usual keyboard height when there is none. Turned or not, coming back with
 * the keyboard up can also leave out the bar, until the field loses focus. Every
 * other height passes through untouched.
 *
 * Turning can also leave `offsetTop` at 76-95 for good while the page is
 * exactly as tall as its visible part and has not moved. Following it put the
 * message box behind the keyboard, so the offset is held to the room there is.
 */
export type VisibleViewport = { height: number; offsetTop: number; innerHeight: number };

/** The bar above the keys, which is all iOS counts when it loses the keyboard. */
const BAR_PX = { min: 20, max: 100, usual: 68 };
/** Keyboard, suggestions and bar on an iPhone. */
const KEYBOARD_PX = { upright: 396, sideways: 292 };
/** A keyboard always leaves less than this share of the screen. */
const KEYBOARD_UP_SHARE = 0.7;
/** Turning passes through half-updated sizes; only a height that holds is kept. */
const SETTLED_MS = 500;
const STORAGE_KEY = "bawthub-iphone-keyboard";

/** Survives a reload, like the iOS fault, and ends with the app. */
type Memory = {
  launchWidth?: number;
  turned?: boolean;
  /** Before any turn the bar showed without keys: a hardware keyboard. */
  hardware?: boolean;
  heights: Record<number, number>;
};
let memory: Memory | null = null;
/** Tallest reading per width with no field focused. */
const closedHeights = new Map<number, number>();
let settleTimer: ReturnType<typeof setTimeout> | undefined;
/** The user left the app or came back with a field focused, and it still is. */
let leftWithKeyboard = false;

function noteLeaving(): void {
  leftWithKeyboard = isEditableElement(document.activeElement);
}

function recall(): Memory {
  if (memory) return memory;
  document.addEventListener("visibilitychange", noteLeaving);
  try {
    memory = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as Memory | null;
  } catch { /* storage is off: this page load only */ }
  return memory ??= { heights: {} };
}

function save(): void {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(memory)); } catch { /* same */ }
}

export function isIphoneHomeScreenApp(): boolean {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true && /iPhone/.test(navigator.userAgent);
}

export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA") return !(el as HTMLTextAreaElement).readOnly && !(el as HTMLTextAreaElement).disabled;
  if (tag !== "INPUT") return false;
  const input = el as HTMLInputElement;
  if (input.readOnly || input.disabled) return false;
  return !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(input.type);
}

/** Null where the browser has no `visualViewport`. Listen to that for changes. */
export function readVisibleViewport(): VisibleViewport | null {
  const vv = window.visualViewport;
  if (!vv) return null;
  const reported = { height: vv.height, offsetTop: vv.offsetTop, innerHeight: window.innerHeight };
  if (!isIphoneHomeScreenApp()) return reported;
  // Not `innerWidth`: after a turn iOS corrects that last, past every event.
  const width = document.documentElement.clientWidth;
  // A turn can leave a scale of 3 on a page that is not zoomed; a real zoom
  // shows that much less of its width.
  const zoomed = Math.abs(vv.scale - 1) > 0.01 && Math.abs(vv.width * vv.scale - width) <= width * 0.02;
  if (zoomed) return reported;
  reported.offsetTop = Math.min(vv.offsetTop, Math.max(0, window.innerHeight - vv.height));

  const upright = width < Math.max(screen.width, screen.height);
  const screenHeight = upright ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
  const closed = closedHeights.get(width);
  const state = recall();
  if (state.launchWidth === undefined || (state.launchWidth !== width && !state.turned)) {
    state.turned = state.launchWidth !== undefined;
    state.launchWidth ??= width;
    save();
  }
  if (!isEditableElement(document.activeElement)) {
    leftWithKeyboard = false;
    // Mid-turn, iOS can pair the new width with the old, taller height.
    closedHeights.set(width, Math.max(closed ?? 0, Math.min(vv.height, screenHeight)));
    return reported;
  }

  /** The height above the keyboard and its bar, on a screen this tall without them. */
  const aboveKeyboard = (full: number) =>
    state.heights[width] ?? Math.max(0, full - (upright ? KEYBOARD_PX.upright : KEYBOARD_PX.sideways));
  // iOS also scrolls the page by a wrong height; the shell scrolls it back.
  const corrected = (height: number): VisibleViewport => ({ height, offsetTop: 0, innerHeight: height });

  if (vv.height > 0 && vv.height < screenHeight * KEYBOARD_UP_SHARE) {
    const known = aboveKeyboard(closed ?? screenHeight);
    if (leftWithKeyboard && Math.abs(vv.height - known - BAR_PX.usual) <= 2) return corrected(known);
    if (state.hardware) {
      state.hardware = false;
      save();
    }
    // It can still be that uncounted bar here, when the keyboard is not the usual height.
    if (!leftWithKeyboard && state.heights[width] !== vv.height) {
      const { height } = vv;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        if (document.documentElement.clientWidth !== width || vv.height !== height || !isEditableElement(document.activeElement)) return;
        state.heights[width] = height;
        save();
      }, SETTLED_MS);
    }
    return reported;
  }

  // A hardware keyboard shows the same bar on its own. Before a turn iOS counts
  // right, so the bar alone then means one; after a turn it counts as wrong.
  const covered = closed === undefined ? BAR_PX.usual : closed - vv.height;
  const barAlone = covered >= BAR_PX.min && covered <= BAR_PX.max;
  if (barAlone && !state.turned && !state.hardware) {
    state.hardware = true;
    save();
  }
  const onlyBar = barAlone && state.turned === true && !state.hardware;
  if (vv.height > 0 && !onlyBar) return reported;
  const full = closed ?? (vv.height > 0 ? vv.height + covered : vv.height + screenHeight);
  return corrected(aboveKeyboard(full));
}
