/**
 * Bottom clearance for the iOS hardware-keyboard accessory bar (TASK-1951).
 *
 * With a hardware keyboard attached, iOS floats its accessory bar (previous /
 * next / done) over the bottom of the page. On an iPhone it covered the
 * composer, and re-measuring the visual viewport after focus did not help,
 * so iOS does not report the bar there. There is no reliable hardware-keyboard
 * signal, so this works from geometry only:
 *
 * - armed only after the focus animation has settled with no software-keyboard
 *   evidence at any point in the focus episode (see softKeyboardEvidence).
 *   Evidence is latched until a real blur, so a keyboard that opened and
 *   closed early, or opens after arming, keeps the reserve off for the rest of
 *   the episode. Moving between fields keeps the episode; a blur ends it;
 * - only while an editable element is focused on a touch-only iOS/iPadOS
 *   device (no hover, coarse pointer), so desktop, touch laptops and Android
 *   never reserve (TASK-2669);
 * - only the part of the bar the browser did not already report: if iOS
 *   reports 55px, at most 9px more is kept clear.
 */

/** Measured from an iPhone screenshot: the bar's top sits ~57pt above
 *  the visible bottom; keep a small gap above it. */
export const ACCESSORY_BAR_CLEARANCE_PX = 64;

/** Same threshold the chat uses to tell a software keyboard apart. */
export const SOFTWARE_KEYBOARD_INSET_PX = 100;

export function reportedKeyboardInset(innerHeight: number, vv: { height: number; offsetTop: number }): number {
  return Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
}

/**
 * True when the current geometry shows a software keyboard: either the visual
 * viewport reports a keyboard-sized inset (iOS, Android overlays-content), or
 * the layout viewport itself shrank by that much since the last unfocused
 * measurement (Android with interactive-widget=resizes-content, where
 * innerHeight and visualViewport.height drop together and the inset stays 0).
 */
export function softKeyboardEvidence(args: {
  baselineInnerHeight: number;
  innerHeight: number;
  reportedInset: number;
}): boolean {
  return args.reportedInset >= SOFTWARE_KEYBOARD_INSET_PX
    || args.baselineInnerHeight - args.innerHeight >= SOFTWARE_KEYBOARD_INSET_PX;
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

/**
 * The accessory bar is an iOS/iPadOS feature. Android with a hardware keyboard
 * has the same geometry (touch-only, editable focused, no software keyboard)
 * but no bar, so reserving there opened an empty gap under the composer.
 * iPadOS can report a desktop "MacIntel" platform; touch points tell it apart.
 */
export function isAppleTouchPlatform(nav: { userAgent?: string; platform?: string; maxTouchPoints?: number } | undefined): boolean {
  if (!nav) return false;
  if (/iPhone|iPad|iPod/i.test(nav.userAgent ?? "") || /iPhone|iPad|iPod/i.test(nav.platform ?? "")) return true;
  return nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1;
}

export function accessoryBarReserve(args: {
  armed: boolean;
  editableFocused: boolean;
  touchOnly: boolean;
  appleTouch: boolean;
  reportedInset: number;
}): number {
  if (!args.armed || !args.editableFocused || !args.touchOnly || !args.appleTouch) return 0;
  if (args.reportedInset >= SOFTWARE_KEYBOARD_INSET_PX) return 0;
  return Math.max(0, ACCESSORY_BAR_CLEARANCE_PX - args.reportedInset);
}
