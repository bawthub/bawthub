"use client";

import { useId, useLayoutEffect, type ComponentType, type ReactNode } from "react";
import { create } from "zustand";

export interface ToolsChoice {
  label: string;
  value: string;
  /** `count` is shown only on view tabs; `description` and `icon` only in a dropdown. */
  options: { value: string; label: string; count?: number | null; description?: string; icon?: ReactNode }[];
  /** Minimum width of the open dropdown, wider than the compact trigger. */
  menuMinWidth?: number;
  onChange: (value: string) => void;
  segmented?: boolean;
  /** The page's views (layer 3, TASK-2168): shown as ViewTabs at the start of
   *  the page header row, never folded into a dropdown. At most one per page. */
  view?: boolean;
  /** For a view choice whose page renders `<ViewTabPanel idBase=…>`: the tabs
   *  use this id prefix and point at that panel. Without it they control none. */
  panelIdBase?: string;
}

export interface ToolsAction {
  label: string;
  Icon: ComponentType<{ className?: string }>;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  busy?: boolean;
  pressed?: boolean;
}

export interface ToolsPageControls {
  /** Optional active child owns independent fetch/actions (e.g. release history). */
  detailControlsKey?: string;
  search?: { label: string; value: string; onChange: (value: string) => void };
  /** Bot picker control (TASK-2168), first in the header row. Without
   *  value/onChange it reads and sets the app-wide selected bot.
   *  `includeInactive` lists inactive bots too (the Bots editor can reactivate them). */
  bot?: { value?: string; onChange?: (botId: string) => void; includeInactive?: boolean };
  choices?: ToolsChoice[];
  actions?: ToolsAction[];
  count?: string;
  status?: { label: string; className?: string };
}

interface Registration {
  owner: string;
  controls: ToolsPageControls;
}

interface ControlsState {
  pages: Record<string, Registration | undefined>;
  publish: (path: string, owner: string, controls: ToolsPageControls) => void;
  remove: (path: string, owner: string) => void;
}

/** Data/actions remain with their mounted page, never a second fetch/poll owner.
 * The layout reads this snapshot; owner-CAS cleanup cannot clear a newer mount. */
export const useToolsControls = create<ControlsState>((set) => ({
  pages: {},
  publish: (path, owner, controls) => set((s) => ({
    pages: { ...s.pages, [path]: { owner, controls } },
  })),
  remove: (path, owner) => set((s) => s.pages[path]?.owner === owner
    ? { pages: { ...s.pages, [path]: undefined } } : s),
}));

/** Publish after each page commit so actions always see its latest data/guards.
 * Pages do not subscribe to these snapshots, preventing a render feedback loop. */
export function useToolsPageControls(path: string, controls: ToolsPageControls) {
  const owner = useId();
  useLayoutEffect(() => {
    useToolsControls.getState().publish(path, owner, controls);
  });
  useLayoutEffect(() => () => {
    useToolsControls.getState().remove(path, owner);
  }, [path, owner]);
}

interface OptionsState {
  pages: Record<string, Record<string, string>>;
  set: (path: string, key: string, value: string) => void;
}

/** UI-only page options are shared with the section bar, not page-local state.
 * In-memory per-route preferences survive navigation, without DB/config writes. */
export const useToolsOptions = create<OptionsState>((set) => ({
  pages: {},
  set: (path, key, value) => set((s) => ({
    pages: { ...s.pages, [path]: { ...s.pages[path], [key]: value } },
  })),
}));

export function useToolsOption<T extends string>(path: string, key: string, initial: T) {
  const value = useToolsOptions((s) => (s.pages[path]?.[key] ?? initial) as T);
  return [value, (next: T) => useToolsOptions.getState().set(path, key, next)] as const;
}
