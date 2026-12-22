"use client";

import { Loader2 } from "lucide-react";
import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode,
} from "react";
import { Button } from "./Button";

/**
 * One save bar per page (TASK-3230). Sections with editable fields register
 * their dirty state, save and discard; when any is dirty a single
 * "Unsaved changes · Discard · Save" bar pins to the bottom of the routed
 * pane. Save writes every dirty section, Discard reverts them all. Instant
 * toggles and list rows that save on their own don't register.
 */
export type SaveSection = {
  dirty: boolean;
  /** Resolve `false` (or throw) when the save failed; the edits stay. */
  save: () => Promise<boolean | void>;
  discard: () => void;
};

type Registry = {
  register: (id: string, section: { current: SaveSection }) => () => void;
  setDirty: (id: string, dirty: boolean) => void;
  dirty: boolean;
  /** Ask before throwing edits away; true when there are none or the user agrees. Discards on agree. */
  confirmLeave: () => boolean;
};

const SaveBarContext = createContext<Registry | null>(null);
export const LEAVE_PROMPT = "You have unsaved changes. Leave without saving?";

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
  return { dirty: registry?.dirty ?? false, confirmLeave: registry?.confirmLeave ?? (() => true) };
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
        if (await section.current.save() === false) { setFailed("Some changes didn't save."); return; }
      }
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "Some changes didn't save.");
    } finally {
      setSaving(false);
    }
  };

  const confirmLeave = useCallback(() => {
    if (!dirty) return true;
    if (!window.confirm(LEAVE_PROMPT)) return false;
    discard();
    return true;
  }, [dirty, discard]);

  // Leaving the page asks first: a full unload, or an in-app link click.
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.origin !== window.location.origin) return;
      if (link.pathname === window.location.pathname) return;
      if (!window.confirm(LEAVE_PROMPT)) { event.preventDefault(); event.stopPropagation(); }
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", click, true);
    };
  }, [dirty]);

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
