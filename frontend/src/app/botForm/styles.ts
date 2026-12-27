/**
 * Sizes for the bot form, following its own width (phone, split pane), not the
 * window. The host is an `@container`; the wider of the two is 576px and up.
 */
export const FORM_SIZES = "[--field:148px] [--control:44px] @[36rem]:[--field:184px] @[36rem]:[--control:40px]";

export const CARD = "min-w-0 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-1)]";
export const LABEL = "text-label font-medium text-white/90";
export const HINT = "text-caption leading-relaxed text-white/65";
export const WARN = "text-caption text-amber-200";
export const WARN_BORDER = "!border-amber-300/60";
/** A text button; the full 44px to press where the form is phone-sized. */
export const LINK = "touch-hit text-caption text-cyan-200 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300";
export const INPUT = "selection-focus-yellow block w-full min-w-0 rounded-lg border border-white/20 bg-black/30 px-3 py-2 text-base text-white placeholder:text-white/40 focus:outline-none";
/** The shared pickers' own trigger, dressed as INPUT. */
const PICKER_BASE = "min-h-11 !rounded-lg !bg-black/30 !text-base";
export const PICKER = `${PICKER_BASE} !border-white/20 hover:!border-white/30`;
export const PICKER_WARN = `${PICKER_BASE} ${WARN_BORDER}`;
/** A control in an Advanced row. */
export const FIELD = "w-full min-w-0 min-h-[var(--control)] rounded-lg border border-white/15 bg-slate-800/80 px-2.5 py-1 text-body text-white/90 placeholder:text-white/45 focus-visible:outline-2 focus-visible:outline-cyan-300";
/** The shared pickers' own trigger, dressed as FIELD. */
export const FIELD_PICKER = "min-h-[var(--control)] !rounded-lg !border-white/15 !bg-slate-800/80 !px-2.5 !py-1 !text-body !text-white/90";
