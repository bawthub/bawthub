"use client";

import clsx from "clsx";

/** The drawing of a switch, for a row or button that is itself the control. */
export function SwitchTrack({ on, className }: { on: boolean; className?: string }) {
  return (
    <span aria-hidden="true" data-switch-track={on ? "on" : "off"}
      className={clsx("relative inline-block h-5 w-9 shrink-0 rounded-full transition-colors", on ? "bg-cyan-500/80" : "bg-white/15", className)}>
      <span className={clsx("absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform", on && "translate-x-4")} />
    </span>
  );
}

/**
 * The app's on/off control (TASK-3981): saves nothing itself, says what changed.
 * It is as small as its track and takes a 44px press, so it fits compact rows.
 * A row whose whole width toggles is its own `role="switch"` button with a
 * SwitchTrack inside; never put this button in another one.
 */
export function Switch({ label, on, onChange, words = false, id, disabled, title, className }: {
  /** Accessible name; omit only when a <label htmlFor> names it. */
  label?: string;
  on: boolean;
  onChange: (on: boolean) => unknown;
  /** Say On or Off beside the track. */
  words?: boolean;
  id?: string;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <button type="button" role="switch" id={id} aria-checked={on} aria-label={label} title={title} disabled={disabled}
      onClick={() => onChange(!on)}
      className={clsx("touch-hit inline-flex shrink-0 items-center gap-2 rounded-full text-caption focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50", className)}>
      {words && (on ? "On" : "Off")}
      <SwitchTrack on={on} />
    </button>
  );
}
