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
 * toggles and list rows that save on their own don't register.
 */
export type SaveSection = {
  dirty: boolean;
  /** Resolve `false` (or throw) when the save failed, or "refused" when nothing
   * was sent and the section already said what to fix; the edits stay. */
  save: () => Promise<boolean | "refused" | void>;
  discard: () => void;
  /** True when these search params open another record on the same page. */
  leavesOn?: (params: URLSearchParams) => boolean;
};

type Registry = {
  register: (id: string, section: { current: SaveSection }) => () => void;
  setDirty: (id: string, dirty: boolean) => void;
  dirty: boolean;
  /** Ask before throwing edits away; true when there are none or the user agrees. Discards on agree. */
  confirmLeave: () => Promise<boolean>;
};

const SaveBarContext = createContext<Registry | null>(null);
const nothingToLose = () => Promise.resolve(true);

export function useSaveSection(section: SaveSection) {
  const registry = useContext(SaveBarContext);
  const id = useId();
  const latest = useRef(section);
  useLayoutEffect(() => { latest.current = section; });
  useLayoutEffect(() => registry?.register(id, latest), [registry, id]);
  useEffect(() => registry?.setDirty(id, section.dirty), [registry, id, section.dirty]);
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
  const [dirtyIds, setDirtyIds] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const dirty = dirtyIds.size > 0;
  // The failure was about edits that are gone now.
  if (failed && !dirty && !saving) setFailed(null);

  const setDirty = useCallback((id: string, next: boolean) => setDirtyIds((current) => {
    if (current.has(id) === next) return current;
    const copy = new Set(current);
    if (next) copy.add(id); else copy.delete(id);
    return copy;
  }), []);
  const register = useCallback((id: string, section: { current: SaveSection }) => {
    sections.current.set(id, section);
    return () => { sections.current.delete(id); setDirty(id, false); };
  }, [setDirty]);

  const dirtySections = () => [...sections.current.values()].filter((section) => section.current.dirty);
  const discard = useCallback(() => {
    setFailed(null);
    for (const section of [...sections.current.values()]) if (section.current.dirty) section.current.discard();
  }, []);
  const save = async () => {
    setSaving(true);
    setFailed(null);
    try {
      for (const section of dirtySections()) {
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
  const confirmLeave = useCallback(() => {
    if (!dirty) return nothingToLose();
    leaving.current ??= confirmAction({
      title: "Leave without saving?", description: "Your unsaved changes will be lost.",
      confirmLabel: "Leave", cancelLabel: "Stay", tone: "warn",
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
        || [...sections.current.values()].some((section) => section.current.leavesOn?.(next.searchParams));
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
      {(dirty || saving) && (
        <div className="sticky bottom-0 z-30 mt-3 pb-[env(safe-area-inset-bottom,0px)]" data-testid="page-save-bar">
          <div role="region" aria-label="Unsaved changes"
            className="flex flex-wrap items-center gap-2 rounded-2xl border border-amber-300/25 bg-slate-950/92 px-3 py-2 shadow-[0_-8px_24px_rgba(0,0,0,0.35)] backdrop-blur-xl">
            <span className="flex min-w-0 flex-1 items-center gap-2 text-body text-white/85">
              {saving ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
                : <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />}
              <span className="truncate">{saving ? "Saving…" : "Unsaved changes"}</span>
              {failed && <span role="alert" className="truncate text-caption text-red-300">{failed}</span>}
            </span>
            <Button variant="ghost" className="min-h-11" disabled={saving} onClick={discard}>Discard</Button>
            <Button variant="primary" className="min-h-11" disabled={saving} onClick={() => void save()}>Save</Button>
          </div>
        </div>
      )}
    </SaveBarContext.Provider>
  );
}
