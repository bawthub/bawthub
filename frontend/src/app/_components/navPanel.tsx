"use client";

import { Check } from "lucide-react";
import Link from "@/lib/AppLink";
import type { ResolvedMainMenuItem } from "@/lib/navigation/types";
import { navigationIconFor } from "../navigationIconRegistry";
import { NAV_TONE_COLORS, type SecondaryNavTone } from "../SecondaryNav";
import { createElement } from "react";
import type { CSSProperties } from "react";

/**
 * Shared look for the bar's dropdown panels (section and group menus,
 * TASK-2174): the bar's own glass, hung flush off the bar's bottom edge, with
 * the opening pill's tint running down into it like a tab, and items in their
 * page/section tone.
 */

/** A panel hanging off the bar: square top, no top border, rounded bottom. */
export const NAV_PANEL_FLUSH_CLASS =
  "app-top-nav-capsule-glass fixed z-popup overflow-y-auto rounded-b-xl border border-t-0 border-cyan-200/20 p-1.5 text-white/90";
/** A panel that had to open above its trigger: same glass, fully rounded. */
export const NAV_PANEL_FLOATING_CLASS =
  "app-top-nav-capsule-glass fixed z-popup overflow-y-auto rounded-xl border border-cyan-200/20 p-1.5 text-white/90";

/** `#rrggbb` + alpha as rgba(), for tints of a tone colour. */
export function tint(hex: string, alpha: number) {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function toneOf(tone: string | undefined, fallback: SecondaryNavTone = "cyan") {
  return NAV_TONE_COLORS[(tone ?? fallback) as SecondaryNavTone] ?? NAV_TONE_COLORS[fallback];
}

const PANEL_MAX_WIDTH = 320;

/**
 * Panel width: its widest row plus padding (max-content), never narrower than
 * the opening pill so the tab joint stays clean, and capped so long labels wrap
 * instead of running off-screen. `fixed` (phones) overrides all of it.
 */
export function navPanelSize(floor: number, fixed?: number): CSSProperties {
  if (fixed !== undefined) return { width: fixed };
  return { width: "max-content", minWidth: Math.round(floor), maxWidth: `min(${PANEL_MAX_WIDTH}px, calc(100vw - 16px))` };
}

export type NavPanelTab = { left: number; top: number; width: number; height: number };

/** Room a panel keeps from the screen's edges. */
export const VIEWPORT_GUTTER = 8;

/** A panel's left edge: its tab's, moved in to fit the screen but never past either side of the tab. */
export function navPanelLeft(tab: NavPanelTab, width: number) {
  return Math.max(0, Math.min(tab.left, Math.max(window.innerWidth - VIEWPORT_GUTTER, tab.left + tab.width) - width));
}

/** The top bar, or the second bar: its tabs' own row when the page's controls sit in a row below them. */
const BAR_SELECTOR = '.app-top-nav-capsule-glass, .app-top-nav-capsule-glass-dense, [data-nav-rows="two"] > [data-section-bar]';

/**
 * Where a panel opened from `trigger` hangs: flush with the bottom edge of the
 * bar that contains it, plus the tab strip from the trigger down to that edge.
 * A trigger scrolled partly out of the bar gets a tab as wide as what shows.
 */
export function flushAnchor(trigger: Element) {
  const pill = trigger.getBoundingClientRect();
  const bar = trigger.closest(BAR_SELECTOR)?.getBoundingClientRect() ?? pill;
  const top = Math.max(bar.bottom, pill.bottom);
  const left = Math.max(bar.left, pill.left);
  return { top, tab: { left, top: pill.top, width: Math.max(0, Math.min(bar.right, pill.right) - left), height: top - pill.top } };
}

/** Group heading in a muted version of the section accent. */
export function headingStyle(sectionTone: string | undefined): CSSProperties {
  return { color: tint(toneOf(sectionTone).hover, 0.72) };
}

/** The tint running from the opening pill into the panel (render beside the panel). */
export function NavPanelTabs({ tab, panelLeft, tone }: { tab: NavPanelTab; panelLeft: number; tone: string | undefined }) {
  const color = toneOf(tone).hover;
  return (
    <>
      <div
        aria-hidden="true"
        className="pointer-events-none fixed z-popup rounded-t-xl"
        style={{ ...tab, background: `linear-gradient(180deg, ${tint(color, 0.16)} 0%, ${tint(color, 0.10)} 100%)` }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed z-popup h-3"
        style={{ top: tab.top + tab.height, left: Math.max(tab.left, panelLeft), width: tab.width, background: `linear-gradient(180deg, ${tint(color, 0.10)} 0%, transparent 100%)` }}
      />
    </>
  );
}

/** One page row: icon in the page's tone (else the section's), tinted on hover/focus and when current. */
export function NavPanelLink({
  page,
  active,
  sectionTone,
  onClick,
  inColumns = false,
}: {
  page: ResolvedMainMenuItem;
  active: boolean;
  sectionTone: string | undefined;
  onClick: () => void;
  /** In a grouped list's columns: taller rows, and less side padding on the narrowest phones. */
  inColumns?: boolean;
}) {
  const tone = toneOf(page.tone, (sectionTone as SecondaryNavTone) ?? "cyan");
  return (
    <Link
      href={page.href}
      prefetch={false}
      aria-current={active ? "page" : undefined}
      title={page.description || undefined}
      onClick={onClick}
      style={{ "--tone-tint": tint(tone.hover, 0.14), "--tone-ring": tint(tone.active, 0.6), ...(active ? { color: tone.active, background: tint(tone.hover, 0.18) } : {}) } as CSSProperties}
      className={`flex items-center rounded-lg text-label outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--tone-ring)] ${
        inColumns
          ? "min-h-11 gap-[9px] px-[9px] @max-[340px]:gap-1.5 @max-[340px]:px-[5px] pointer-fine:min-h-9"
          : "min-h-10 gap-2.5 px-2.5 sm:min-h-8"
      } ${
        active ? "" : "text-white/85 hover:bg-[var(--tone-tint)] hover:text-white focus-visible:bg-[var(--tone-tint)]"
      }`}
    >
      <span aria-hidden="true" className="flex shrink-0" style={{ color: active ? tone.active : tone.hover }}>{createElement(navigationIconFor(page.icon), { className: "h-4 w-4" })}</span>
      <span className="min-w-0 flex-1 break-words py-0.5 font-medium leading-snug">{page.label}</span>
      {active ? <Check className="h-3.5 w-3.5 shrink-0" style={{ color: tone.active }} aria-hidden="true" /> : null}
    </Link>
  );
}
