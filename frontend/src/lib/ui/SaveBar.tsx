"use client";

import { Loader2 } from "lucide-react";
import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode,
} from "react";
import { guardNavigation } from "@/lib/navigationGuard";
import { Button } from "./Button";
import { confirmAction } from "./confirmAction";

/**
 * One save bar per page (TASK-3230). Sections with editable fields register
 * their dirty state, save and discard; when any is dirty a single
 * "Unsaved changes · Discard · Save" bar pins to the bottom of the routed
 * pane. Save writes every dirty section, Discard reverts them all. Instant
 * toggles don't register. An editor with a Save button of its own (a dialog, a
 * list row) registers without `save`: leaving still asks, the bar ignores it.
 */
export type SaveSection = {
  dirty: boolean;
  /** Resolve `false` (or throw) when the save failed, or "refused" when nothing
   * was sent and the section already said what to fix; the edits stay. */
  save?: () => Promise<boolean | "refused" | void>;
  discard: () => void;
  /** What to do before this section can be saved. The bar says it and turns Save off. */
  blocked?: string | false;
  /** True when these search params (or this hash) open another record on the same page. */
  leavesOn?: (params: URLSearchParams, hash: string) => boolean;
};

/** `inBar`: whether the bar saves it. */
type DirtySection = { inBar: boolean; blocked: string };

type Registry = {
  register: (id: string, section: { current: SaveSection }) => () => void;
  setDirty: (id: string, dirty: DirtySection | null) => void;
  dirty: boolean;
  /** Ask before throwing edits away; true when there are none or the user agrees. Discards on agree.
   * `action` is the word for what throws them away. */
  confirmLeave: (action?: string) => Promise<boolean>;
};

const SaveBarContext = createContext<Registry | null>(null);
const nothingToLose = () => Promise.resolve(true);

export function useSaveSection(section: SaveSection) {
  const registry = useContext(SaveBarContext);
  const id = useId();
  const latest = useRef(section);
  useLayoutEffect(() => { latest.current = section; });
  useLayoutEffect(() => registry?.register(id, latest), [registry, id]);
  const inBar = !!section.save;
  const blocked = section.blocked || "";
  useEffect(() => registry?.setDirty(id, section.dirty ? { inBar, blocked } : null), [registry, id, section.dirty, inBar, blocked]);
}

/**
 * For an editor in a dialog or sheet with its own Save button: leaving the page
 * asks before dropping what was typed, and so does the returned close (X,
 * Cancel, Escape and Back), about this editor alone (TASK-4324).
 */
export function useCloseEditor(dirty: boolean, close: () => void): () => void {
  useSaveSection({ dirty, discard: close });
  const asking = useRef(false);
  return () => {
    if (!dirty) { close(); return; }
    if (asking.current) return;
    asking.current = true;
    void confirmAction({
      title: "Close without saving?", description: "Your unsaved changes will be lost.",
      confirmLabel: "Discard", cancelLabel: "Keep editing", tone: "warn",
    }).then((ok) => { if (ok) close(); }).finally(() => { asking.current = false; });
  };
}

/** Page-level unsaved state, e.g. to ask before switching the edited record. */
export function useUnsavedChanges() {
  const registry = useContext(SaveBarContext);
  return { dirty: registry?.dirty ?? false, confirmLeave: registry?.confirmLeave ?? nothingToLose };
}

/** A page owns one bar: an inner scope (e.g. ToolsPageShell inside a page that
 * already opened one to ask before switching records) joins the outer one. */
export function SaveBarScope({ children, own = false }: { children: ReactNode; /** A dialog's own bar: its editors save there, not on the page under it. */ own?: boolean }) {
  const outer = useContext(SaveBarContext);
  return outer && !own ? <>{children}</> : <PageSaveBar>{children}</PageSaveBar>;
}

function PageSaveBar({ children }: { children: ReactNode }) {
  const sections = useRef(new Map<string, { current: SaveSection }>());
  /** Each section with unsaved edits. */
  const [dirtyIds, setDirtyIds] = useState<ReadonlyMap<string, DirtySection>>(new Map());
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const dirty = dirtyIds.size > 0;
  const inBar = [...dirtyIds.values()].filter((section) => section.inBar);
  const barDirty = inBar.length > 0;
  const blocked = inBar.find((section) => section.blocked)?.blocked;
  // The failure was about edits that are gone now.
  if (failed && !barDirty && !saving) setFailed(null);

  const setDirty = useCallback((id: string, next: DirtySection | null) => setDirtyIds((current) => {
    const was = current.get(id);
    if (was?.inBar === next?.inBar && was?.blocked === next?.blocked) return current;
    const copy = new Map(current);
    if (next) copy.set(id, next); else copy.delete(id);
    return copy;
  }), []);
  const register = useCallback((id: string, section: { current: SaveSection }) => {
    sections.current.set(id, section);
    return () => { sections.current.delete(id); setDirty(id, null); };
  }, [setDirty]);

  const dirtySections = () => [...sections.current.values()].filter((section) => section.current.dirty);
  const discard = useCallback((barOnly = false) => {
    setFailed(null);
    for (const { current: section } of [...sections.current.values()]) {
      if (section.dirty && (!barOnly || section.save)) section.discard();
    }
  }, []);
  const save = async () => {
    setSaving(true);
    setFailed(null);
    try {
      for (const section of dirtySections()) {
        if (!section.current.save) continue;
        const saved = await section.current.save();
        if (saved === "refused") return;
        if (saved === false) { setFailed("Some changes didn't save."); return; }
      }
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "Some changes didn't save.");
    } finally {
      setSaving(false);
    }
  };

  // One question at a time: leaving again while it's open waits for the same answer.
  const leaving = useRef<Promise<boolean> | null>(null);
  const confirmLeave = useCallback((action = "Leave") => {
    if (!dirty) return nothingToLose();
    leaving.current ??= confirmAction({
      title: `${action} without saving?`, description: "Your unsaved changes will be lost.",
      confirmLabel: action, cancelLabel: action === "Leave" ? "Stay" : "Cancel", tone: "warn",
    }).then((ok) => { if (ok) discard(); return ok; }).finally(() => { leaving.current = null; });
    return leaving.current;
  }, [dirty, discard]);

  // Leaving asks first: a full unload, or any in-app navigation to another
  // page or, where a section says so, to another record on this one.
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    const release = guardNavigation((next, current) => {
      const leaves = next.pathname !== current.pathname
        || [...sections.current.values()].some((section) => section.current.leavesOn?.(next.searchParams, next.hash));
      return !leaves || confirmLeave();
    });
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("beforeunload", unload);
      release();
    };
  }, [dirty, confirmLeave]);

  const registry = useMemo(() => ({ register, setDirty, dirty, confirmLeave }), [register, setDirty, dirty, confirmLeave]);
  return (
    <SaveBarContext.Provider value={registry}>
      {children}
      {(barDirty || saving) && (
        <div data-pinned-bar="" className="sticky bottom-0 z-30 mt-3 pb-[env(safe-area-inset-bottom,0px)]" data-testid="page-save-bar">
          <div role="region" aria-label="Unsaved changes"
            className="flex flex-wrap items-center gap-2 rounded-2xl border border-amber-300/25 bg-slate-950/92 px-3 py-2 shadow-[0_-8px_24px_rgba(0,0,0,0.35)] backdrop-blur-xl">
            <span className="flex min-w-0 flex-1 items-center gap-2 text-body text-white/85">
              {saving ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
                : <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />}
              <span className="truncate">{saving ? "Saving…" : blocked || "Unsaved changes"}</span>
              {failed && <span role="alert" className="truncate text-caption text-red-300">{failed}</span>}
            </span>
            <Button variant="secondary" className="min-h-11" disabled={saving} onClick={() => discard(true)}>Discard</Button>
            <Button variant="primary" className="min-h-11" disabled={saving || !!blocked} onClick={() => void save()}>Save</Button>
          </div>
        </div>
      )}
    </SaveBarContext.Provider>
  );
}
