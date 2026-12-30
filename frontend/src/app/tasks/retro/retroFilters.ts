// TASK-2752: Usage page filters. All state lives in the URL so the page
// header row (TasksToolbar) and the page read the same view, and a filtered
// view reloads and shares. Dates are whole UTC days, `to` inclusive.
import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { RETRO_ROLES } from "@/lib/taskRetro";

export const RETRO_MAX_DAYS = 92;
const DAY = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export type RetroPreset = "week" | "7d" | "30d" | "custom";
export const RETRO_PRESETS: { value: RetroPreset; label: string }[] = [
  { value: "week", label: "This week" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "custom", label: "Custom range" },
];
export const RETRO_ROLE_OPTIONS = [
  { value: "all", label: "All roles" },
  ...RETRO_ROLES.map((r) => ({ value: r, label: r[0].toUpperCase() + r.slice(1) })),
];

/** `custom`: the user picked "Custom range", which stays picked while its dates match a preset. */
export type RetroView = { from: string; to: string; custom?: true; bots: string[]; roles: string[] };

const day = (d: Date) => d.toISOString().slice(0, 10);
const shift = (iso: string, days: number) => day(new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY));
const valid = (v: string | null): v is string =>
  !!v && ISO.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && day(new Date(`${v}T00:00:00Z`)) === v;
export const spanDays = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;

export function mondayOf(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return day(d);
}
export function presetRange(preset: Exclude<RetroPreset, "custom">, now = new Date()): { from: string; to: string } {
  const today = day(now);
  if (preset === "week") { const from = mondayOf(now); return { from, to: shift(from, 6) }; }
  return { from: shift(today, preset === "7d" ? -6 : -29), to: today };
}
export function presetOf(view: Pick<RetroView, "from" | "to" | "custom">, now = new Date()): RetroPreset {
  if (view.custom) return "custom";
  for (const p of ["week", "7d", "30d"] as const) {
    const r = presetRange(p, now);
    if (r.from === view.from && r.to === view.to) return p;
  }
  return "custom";
}
/** The view after picking `preset`. "Custom range" starts from the dates on screen. */
export function withPreset(view: RetroView, preset: RetroPreset, now = new Date()): RetroView {
  if (preset === "custom") return { ...view, custom: true };
  return { ...presetRange(preset, now), bots: view.bots, roles: view.roles };
}
const list = (v: string | null) => [...new Set((v ?? "").split(",").map((s) => s.trim()).filter(Boolean))];

/** Parse the URL; anything invalid falls back to this week. A legacy `?week=` Monday still opens. */
export function parseRetroView(params: URLSearchParams, now = new Date()): RetroView {
  const bots = list(params.get("bots"));
  const roles = list(params.get("roles")).filter((r) => (RETRO_ROLES as readonly string[]).includes(r));
  const from = params.get("from"); const to = params.get("to"); const week = params.get("week");
  if (valid(from) && valid(to) && from <= to && spanDays(from, to) <= RETRO_MAX_DAYS) {
    return { from, to, ...(params.get("range") === "custom" ? { custom: true as const } : {}), bots, roles };
  }
  if (valid(week) && new Date(`${week}T00:00:00Z`).getUTCDay() === 1) return { from: week, to: shift(week, 6), bots, roles };
  return { ...presetRange("week", now), bots, roles };
}
export function retroQueryString(view: RetroView): string {
  const p = new URLSearchParams({ from: view.from, to: view.to });
  if (view.bots.length) p.set("bots", view.bots.join(","));
  if (view.roles.length) p.set("roles", view.roles.join(","));
  return p.toString();
}
/** `params` showing `view`, with everything that isn't ours (the task modal) kept. A picked "Custom range"
 *  is only in the address: the figures don't depend on it, so `retroQueryString` leaves it out. */
export function withRetroView(params: URLSearchParams, view: RetroView): URLSearchParams {
  const out = new URLSearchParams(params);
  for (const k of ["week", "from", "to", "range", "bots", "roles"]) out.delete(k);
  for (const [k, v] of new URLSearchParams(retroQueryString(view))) out.set(k, v);
  if (view.custom) out.set("range", "custom");
  return out;
}
/** Move the range back or forward by its own length, never past today. */
export function stepRange(view: RetroView, dir: -1 | 1): RetroView {
  const n = spanDays(view.from, view.to) * dir;
  return { ...view, from: shift(view.from, n), to: shift(view.to, n) };
}
export const atLatest = (view: RetroView, now = new Date()) => view.to >= day(now);

export function useRetroView() {
  const [params, setParams] = useSearchParams();
  const view = useMemo(() => parseRetroView(params), [params]);
  const setView = useCallback((next: RetroView) => {
    setParams((prev) => withRetroView(prev, next));
  }, [setParams]);
  return { view, setView };
}

/** TASK-4556: what the page breaks usage down by. Kept in the URL (`by`) like the filters, but it
 *  replaces history: it changes the view of the same figures. */
export const USAGE_VIEWS = [
  { key: "overview", label: "Overview" },
  { key: "models", label: "Models" },
  { key: "accounts", label: "Accounts" },
  { key: "bots", label: "Bots" },
] as const;
export type UsageView = typeof USAGE_VIEWS[number]["key"];
export function useUsageView() {
  const [params, setParams] = useSearchParams();
  const by = USAGE_VIEWS.find((v) => v.key === params.get("by"))?.key ?? "overview";
  const setBy = useCallback((next: UsageView) => {
    setParams((prev) => {
      const out = new URLSearchParams(prev);
      if (next === "overview") out.delete("by"); else out.set("by", next);
      return out;
    }, { replace: true });
  }, [setParams]);
  return { by, setBy };
}
