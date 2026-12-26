"use client";

import { requestJson } from "@/lib/apiClient";
import { useEffect, useLayoutEffect } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { onAppResync } from "@/lib/appResync";
import {
  sanitizeToolChipColors,
  TOOL_CHIP_FAMILIES,
  toolChipBgVar,
  toolChipVar,
  TOOL_PANE_KEY,
  PANE_CLEAR_ATTR,
  toolFrameVars,
  toolPaneBg,
  type ToolChipColor,
  type ToolChipColors,
  type ToolColorKey,
} from "./toolChipColors";

export const TOOL_CHIP_COLORS_URL = "/api/preferences/tool-chip-colors";
export const TOOL_CHIP_COLORS_QUERY_KEY = ["tool-chip-colors"] as const;

/** Chip colors plus the header text outline (TASK-2026: on unless saved off), read together. */
export interface ToolLook { colors: ToolChipColors; outline: boolean }

async function fetchToolLook(): Promise<ToolLook> {
  const response = await fetch(TOOL_CHIP_COLORS_URL);
  if (!response.ok) throw new Error(`Tool chip colors failed (${response.status})`);
  const payload = await response.json() as { colors?: unknown; outline?: unknown } | null;
  return { colors: sanitizeToolChipColors(payload?.colors), outline: payload?.outline !== false };
}

function patchToolLook(queryClient: QueryClient, patch: Partial<ToolLook>): void {
  queryClient.setQueryData<ToolLook>(TOOL_CHIP_COLORS_QUERY_KEY, (look) => ({ colors: {}, outline: true, ...look, ...patch }));
}

/** The families an edit touched; null puts one back to its default. */
type ToolChipChanges = Partial<Record<ToolColorKey, ToolChipColor | null>>;

export async function saveToolChipColors(colors: ToolChipChanges): Promise<ToolChipColors> {
  const payload = await requestJson<{ colors?: unknown }>(
    TOOL_CHIP_COLORS_URL, { method: "PUT", body: JSON.stringify({ colors }) }, "Save failed");
  return sanitizeToolChipColors(payload.colors);
}

export const TOOL_CHIP_SAVE_DELAY_MS = 400;
export type ToolChipSaveStatus = { state: "saving" | "saved" | "error"; error?: string };

/*
 * One writer for the whole app. The query cache and DB are global, so the
 * pending changes, PUT queue and generation are module state too. A save that was
 * started on a page the user has since left can therefore never land over a
 * newer edit made after returning.
 */
let pendingChanges: ToolChipChanges | null = null;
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
  const shown = queryClient.getQueryData<ToolLook>(TOOL_CHIP_COLORS_QUERY_KEY)?.colors ?? {};
  patchToolLook(queryClient, { colors: next });
  // Only what changed is sent, so a window with an old copy can't undo another's
  // colors. An empty map is "Reset all": every family, seen here or not.
  const resetAll = Object.keys(next).length === 0;
  for (const family of [...TOOL_CHIP_FAMILIES, TOOL_PANE_KEY] as ToolColorKey[]) {
    if (resetAll || JSON.stringify(shown[family]) !== JSON.stringify(next[family])) {
      pendingChanges = { ...pendingChanges, [family]: next[family] ?? null };
    }
  }
  emitSaveStatus({ state: "saving" });
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; void flushToolChipColorSave(queryClient); }, delayMs);
}

/** Save the pending changes now. PUTs run one at a time, in edit order. */
export function flushToolChipColorSave(queryClient: QueryClient): Promise<void> {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  saveChain = saveChain.then(async () => {
    const next = pendingChanges;
    if (!next) return;
    pendingChanges = null;
    const generation = ++saveGeneration;
    try {
      const saved = await saveToolChipColors(next);
      // A newer edit owns the cache; only the latest save settles it.
      if (generation !== saveGeneration || pendingChanges) return;
      patchToolLook(queryClient, { colors: saved });
      emitSaveStatus({ state: "saved" });
    } catch (err) {
      if (pendingChanges) { // the next save carries these too
        pendingChanges = { ...next, ...(pendingChanges as ToolChipChanges) };
        return;
      }
      emitSaveStatus({ state: "error", error: err instanceof Error ? err.message : "Save failed" });
      await queryClient.invalidateQueries({ queryKey: TOOL_CHIP_COLORS_QUERY_KEY });
    }
  });
  return saveChain;
}

const EMPTY: ToolChipColors = {};

/** Saved overrides and the outline switch; a failed refetch keeps the last good ones. */
export function useToolLook(): ToolLook & { loaded: boolean } {
  const { data, isSuccess } = useQuery({
    queryKey: TOOL_CHIP_COLORS_QUERY_KEY,
    queryFn: fetchToolLook,
    // TASK-2834: load once; saves update the cache, app:resync refreshes.
    staleTime: Infinity,
  });
  return { colors: data?.colors ?? EMPTY, outline: data?.outline ?? true, loaded: isSuccess };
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

/** Apply now via the cache (root attribute follows), then save; a failed save puts the old value back. */
export async function setToolHeaderOutline(queryClient: QueryClient, enabled: boolean): Promise<void> {
  await queryClient.cancelQueries({ queryKey: TOOL_CHIP_COLORS_QUERY_KEY });
  patchToolLook(queryClient, { outline: enabled });
  try {
    const response = await fetch("/api/preferences/tool-header-outline", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    if (!response.ok) throw new Error(`Save failed (${response.status})`);
  } catch (err) {
    // Not a re-read: that could repaint a chip color still waiting to be saved.
    patchToolLook(queryClient, { outline: !enabled });
    throw err;
  }
}

/** Mounted once in the app shell. Edits update the query cache, so they apply live. */
export function useToolChipColorSync(): void {
  const queryClient = useQueryClient();
  const { colors, outline } = useToolLook();
  // A tab that missed an edit elsewhere catches up on resync, never a timer.
  useEffect(() => onAppResync(() => {
    void queryClient.invalidateQueries({ queryKey: TOOL_CHIP_COLORS_QUERY_KEY });
  }, undefined, { spread: true }), [queryClient]);
  useLayoutEffect(() => {
    applyToolChipColors(document.documentElement, colors);
  }, [colors]);
  useLayoutEffect(() => {
    // globals.css drops the .tool-card-head text-shadow under this attribute.
    if (outline) document.documentElement.removeAttribute("data-tool-outline");
    else document.documentElement.setAttribute("data-tool-outline", "off");
  }, [outline]);
}
