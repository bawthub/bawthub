"use client";

import { useEffect, useLayoutEffect } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { onAppResync } from "@/app/chat/stream/appResync";
import {
  sanitizeToolChipColors,
  TOOL_CHIP_FAMILIES,
  toolChipBgVar,
  toolChipVar,
  TOOL_PANE_KEY,
  PANE_CLEAR_ATTR,
  toolFrameVars,
  toolPaneBg,
  type ToolChipColors,
} from "./toolChipColors";

export const TOOL_CHIP_COLORS_URL = "/api/preferences/tool-chip-colors";
export const TOOL_CHIP_COLORS_QUERY_KEY = ["tool-chip-colors"] as const;

export async function fetchToolChipColors(): Promise<ToolChipColors> {
  const response = await fetch(TOOL_CHIP_COLORS_URL);
  if (!response.ok) throw new Error(`Tool chip colors failed (${response.status})`);
  const payload = await response.json() as { colors?: unknown } | null;
  return sanitizeToolChipColors(payload?.colors);
}

export async function saveToolChipColors(colors: ToolChipColors): Promise<ToolChipColors> {
  const response = await fetch(TOOL_CHIP_COLORS_URL, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ colors }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(payload?.error ?? `Save failed (${response.status})`);
  }
  const payload = await response.json() as { colors?: unknown };
  return sanitizeToolChipColors(payload.colors);
}

export const TOOL_CHIP_SAVE_DELAY_MS = 400;
export type ToolChipSaveStatus = { state: "saving" | "saved" | "error"; error?: string };

/*
 * One writer for the whole app. The query cache and DB are global, so the
 * pending map, PUT queue and generation are module state too. A save that was
 * started on a page the user has since left can therefore never land over a
 * newer edit made after returning.
 */
let pendingColors: ToolChipColors | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveChain: Promise<void> = Promise.resolve();
let saveGeneration = 0;
const statusListeners = new Set<(status: ToolChipSaveStatus) => void>();

function emitSaveStatus(status: ToolChipSaveStatus): void {
  for (const listener of statusListeners) listener(status);
}

/** Save progress for the editor; returns an unsubscribe. */
export function subscribeToolChipSaveStatus(listener: (status: ToolChipSaveStatus) => void): () => void {
  statusListeners.add(listener);
  return () => { statusListeners.delete(listener); };
}

/** Apply `next` everywhere now (cache → root vars) and save it after a short pause. */
export function queueToolChipColorSave(queryClient: QueryClient, next: ToolChipColors, delayMs = TOOL_CHIP_SAVE_DELAY_MS): void {
  // A background refetch must not briefly repaint the old color mid-edit.
  void queryClient.cancelQueries({ queryKey: TOOL_CHIP_COLORS_QUERY_KEY });
  queryClient.setQueryData(TOOL_CHIP_COLORS_QUERY_KEY, next);
  pendingColors = next;
  emitSaveStatus({ state: "saving" });
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; void flushToolChipColorSave(queryClient); }, delayMs);
}

/** Save the pending map now. PUTs run one at a time, in edit order. */
export function flushToolChipColorSave(queryClient: QueryClient): Promise<void> {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  saveChain = saveChain.then(async () => {
    const next = pendingColors;
    if (!next) return;
    pendingColors = null;
    const generation = ++saveGeneration;
    try {
      const saved = await saveToolChipColors(next);
      // A newer edit owns the cache; only the latest save settles it.
      if (generation !== saveGeneration || pendingColors) return;
      queryClient.setQueryData(TOOL_CHIP_COLORS_QUERY_KEY, saved);
      emitSaveStatus({ state: "saved" });
    } catch (err) {
      if (pendingColors) return; // the next save carries the full map anyway
      emitSaveStatus({ state: "error", error: err instanceof Error ? err.message : "Save failed" });
      await queryClient.invalidateQueries({ queryKey: TOOL_CHIP_COLORS_QUERY_KEY });
    }
  });
  return saveChain;
}

const EMPTY: ToolChipColors = {};

/** Saved overrides; a failed refetch keeps the last good map. */
export function useToolChipColors(): { colors: ToolChipColors; loaded: boolean } {
  const { data, isSuccess } = useQuery({
    queryKey: TOOL_CHIP_COLORS_QUERY_KEY,
    queryFn: fetchToolChipColors,
    // TASK-2834: load once; saves update the cache, app:resync refreshes.
    staleTime: Infinity,
  });
  return { colors: data ?? EMPTY, loaded: isSuccess };
}

/** Write overrides as `--tool-chip-*` on the root; unset parts use the default or derived fill. */
export function applyToolChipColors(root: HTMLElement, colors: ToolChipColors): void {
  const put = (name: string, color: string | undefined) => {
    if (color) root.style.setProperty(name, color);
    else root.style.removeProperty(name);
  };
  for (const family of TOOL_CHIP_FAMILIES) {
    put(toolChipVar(family), colors[family]?.text);
    put(toolChipBgVar(family), colors[family]?.bg);
  }
  put("--tool-pane-fg", colors[TOOL_PANE_KEY]?.text);
  put("--tool-pane-bg", toolPaneBg(colors[TOOL_PANE_KEY]));
  for (const [name, value] of Object.entries(toolFrameVars(colors[TOOL_PANE_KEY]))) put(name, value);
  // TASK-2026: see-through panes switch cards to the masked Frame layer
  // (useToolPaneMask); at 100% nothing observes and the CSS is unchanged.
  const opacity = colors[TOOL_PANE_KEY]?.bgOpacity;
  if (opacity !== undefined && opacity < 100) root.setAttribute(PANE_CLEAR_ATTR, "");
  else root.removeAttribute(PANE_CLEAR_ATTR);
}

export const TOOL_HEADER_OUTLINE_URL = "/api/preferences/tool-header-outline";
export const TOOL_HEADER_OUTLINE_QUERY_KEY = ["tool-header-outline"] as const;

async function fetchToolHeaderOutline(): Promise<boolean> {
  const response = await fetch(TOOL_HEADER_OUTLINE_URL);
  if (!response.ok) throw new Error(`Tool header outline failed (${response.status})`);
  const payload = await response.json() as { enabled?: unknown } | null;
  return payload?.enabled !== false;
}

/** TASK-2026: tool-header text outline, on unless saved off. */
export function useToolHeaderOutline(): { enabled: boolean; loaded: boolean } {
  const { data, isSuccess } = useQuery({
    queryKey: TOOL_HEADER_OUTLINE_QUERY_KEY,
    queryFn: fetchToolHeaderOutline,
    // TASK-2834: load once; saves update the cache, app:resync refreshes.
    staleTime: Infinity,
  });
  return { enabled: data ?? true, loaded: isSuccess };
}

/** Apply now via the cache (root attribute follows), then save; a failed save restores the server value. */
export async function setToolHeaderOutline(queryClient: QueryClient, enabled: boolean): Promise<void> {
  await queryClient.cancelQueries({ queryKey: TOOL_HEADER_OUTLINE_QUERY_KEY });
  queryClient.setQueryData(TOOL_HEADER_OUTLINE_QUERY_KEY, enabled);
  try {
    const response = await fetch(TOOL_HEADER_OUTLINE_URL, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    if (!response.ok) throw new Error(`Save failed (${response.status})`);
  } catch (err) {
    await queryClient.invalidateQueries({ queryKey: TOOL_HEADER_OUTLINE_QUERY_KEY });
    throw err;
  }
}

/** Mounted once in the app shell. Edits update the query cache, so they apply live. */
export function useToolChipColorSync(): void {
  const queryClient = useQueryClient();
  const { colors } = useToolChipColors();
  // A tab that missed an edit elsewhere catches up on resync, never a timer.
  useEffect(() => onAppResync(() => {
    void queryClient.invalidateQueries({ queryKey: TOOL_CHIP_COLORS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: TOOL_HEADER_OUTLINE_QUERY_KEY });
  }), [queryClient]);
  const { enabled: outline } = useToolHeaderOutline();
  useLayoutEffect(() => {
    applyToolChipColors(document.documentElement, colors);
  }, [colors]);
  useLayoutEffect(() => {
    // globals.css drops the .tool-card-head text-shadow under this attribute.
    if (outline) document.documentElement.removeAttribute("data-tool-outline");
    else document.documentElement.setAttribute("data-tool-outline", "off");
  }, [outline]);
}
