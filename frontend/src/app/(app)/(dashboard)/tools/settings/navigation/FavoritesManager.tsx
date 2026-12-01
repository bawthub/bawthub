"use client";

import { createElement, useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Link2, Loader2, Plus, Trash2, X } from "lucide-react";
import { MAX_NAV_FAVORITES, resolveNavigationFavorites } from "@/lib/navigation/favorites";
import { navigationTargetIdentities, navigationTargetIdentity } from "@/lib/navigation/targets";
import type { NavigationFavorite, NavigationPayload, NavigationTarget } from "@/lib/navigation/types";
import { NAVIGATION_QUERY_KEY, saveNavigationFavorites, useNavigationQuery } from "@/lib/navigation/client";
import { navigationIconFor } from "@/app/navigationIconRegistry";
import { useBots } from "@/lib/useBots";
import RowIconButton from "../_components/RowIconButton";
import { LibraryPanel } from "./editorKit";
import { randomUuid } from "@/lib/randomUuid";

export default function FavoritesManager() {
  const queryClient = useQueryClient();
  const navigation = useNavigationQuery();
  const { bots } = useBots();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [showPicker, setShowPicker] = useState(false);
  const favorites = navigation.data.favorites;
  const resolved = useMemo(() => resolveNavigationFavorites(favorites, navigation.data), [navigation.data, favorites]);
  const existing = useMemo(() => navigationTargetIdentities(favorites), [favorites]);

  const save = useCallback(async (next: NavigationFavorite[]) => {
    const previous = queryClient.getQueryData<NavigationPayload>(NAVIGATION_QUERY_KEY);
    queryClient.setQueryData<NavigationPayload>(NAVIGATION_QUERY_KEY, (current) => current ? { ...current, favorites: next } : current);
    setSaving(true);
    setError(null);
    try {
      queryClient.setQueryData(NAVIGATION_QUERY_KEY, await saveNavigationFavorites({ favorites: next }));
      return true;
    } catch (caught) {
      if (previous) queryClient.setQueryData(NAVIGATION_QUERY_KEY, previous);
      setError(caught instanceof Error ? caught.message : "Save failed");
      return false;
    } finally {
      setSaving(false);
    }
  }, [queryClient]);

  const add = (target: NavigationTarget, label?: string) => {
    if (saving || favorites.length >= MAX_NAV_FAVORITES) return;
    if (existing.has(navigationTargetIdentity(target))) {
      setError("That destination is already in your favorites.");
      return;
    }
    void save([...favorites, { id: `favorite-${randomUuid()}`, target, ...(label?.trim() ? { label: label.trim() } : {}) }])
      .then((ok) => { if (ok) setShowPicker(false); });
  };

  const saveLabel = () => {
    if (!editingId) return;
    const label = editLabel.trim();
    if (label) void save(favorites.map((item) => item.id === editingId ? { ...item, label } : item));
    setEditingId(null);
  };

  const move = (index: number, offset: -1 | 1) => {
    const next = [...favorites];
    const destination = index + offset;
    if (destination < 0 || destination >= next.length) return;
    [next[index], next[destination]] = [next[destination]!, next[index]!];
    void save(next);
  };

  return <div className="space-y-3">
    {error ? <div role="alert" className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-red-400/20 bg-red-950/40 px-3 py-2 text-body text-red-200">
      <span>{error}</span><RowIconButton label="Dismiss error" onClick={() => setError(null)}><X className="h-4 w-4" /></RowIconButton>
    </div> : null}
    {resolved.length === 0 ? <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.025] px-4 py-6 text-center text-body text-[var(--text-muted)]">No favorites saved. Add a page, bot shortcut, or site link.</div> :
      <div className="space-y-2">{resolved.map((favorite, index) => <div key={favorite.id} className="group flex min-h-14 items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 transition hover:bg-[var(--surface-2)] sm:gap-3 sm:px-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.04] text-[var(--text-muted)]">{createElement(navigationIconFor(favorite.icon), { className: "h-4 w-4" })}</span>
        <div className="min-w-0 flex-1">{editingId === favorite.id ? <div className="flex items-center gap-1">
          <label className="sr-only" htmlFor={`favorite-label-${favorite.id}`}>Favorite label</label>
          <input id={`favorite-label-${favorite.id}`} type="text" value={editLabel} onChange={(event) => setEditLabel(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") saveLabel(); if (event.key === "Escape") setEditingId(null); }} className="min-h-11 w-full min-w-0 rounded-lg border border-[var(--border-emphasis)] bg-[var(--surface-0)] px-3 text-reading text-white focus-visible:outline-2 focus-visible:outline-cyan-300" autoFocus />
          <RowIconButton label="Save label" onClick={saveLabel}><Check className="h-4 w-4 text-emerald-300" /></RowIconButton>
          <RowIconButton label="Cancel editing" onClick={() => setEditingId(null)}><X className="h-4 w-4" /></RowIconButton>
        </div> : <button type="button" onClick={() => { setEditingId(favorite.id); setEditLabel(favorite.label); }} className="block min-h-11 w-full min-w-0 py-1 text-left focus-visible:outline-2 focus-visible:outline-cyan-300"><span className="block truncate text-body font-semibold text-[var(--text-primary)]">{favorite.label}</span><span className="block truncate text-caption text-[var(--text-muted)]">{favorite.href}</span></button>}</div>
        {editingId !== favorite.id ? <div className="flex shrink-0 items-center gap-1">
          <RowIconButton label={`Move ${favorite.label} up`} disabled={saving || index === 0} onClick={() => move(index, -1)}><ArrowUp className="h-4 w-4" /></RowIconButton>
          <RowIconButton label={`Move ${favorite.label} down`} disabled={saving || index === resolved.length - 1} onClick={() => move(index, 1)}><ArrowDown className="h-4 w-4" /></RowIconButton>
          <RowIconButton label={`Remove ${favorite.label}`} disabled={saving} onClick={() => void save(favorites.filter((item) => item.id !== favorite.id))}><Trash2 className="h-4 w-4 text-rose-300" /></RowIconButton>
        </div> : null}
      </div>)}</div>}
    {saving ? <div className="flex items-center gap-2 text-caption text-[var(--text-muted)]"><Loader2 className="h-3.5 w-3.5 animate-spin" />Saving…</div> : null}
    {favorites.length < MAX_NAV_FAVORITES ? showPicker ? <div className="rounded-2xl border border-cyan-200/[0.12] bg-black/15 p-3 sm:p-4">
      <div className="mb-3 flex justify-end"><RowIconButton label="Close favorite picker" onClick={() => setShowPicker(false)}><X className="h-4 w-4" /></RowIconButton></div>
      <LibraryPanel catalog={navigation.data.catalog} usedTargets={existing} bots={bots}
        onAddDestination={(destinationKey, params) => add({ kind: "DESTINATION", destinationKey, ...(params ? { params } : {}) })}
        onAddPath={(path, label) => add({ kind: "PATH", path }, label)}
        renderIcon={(destination) => <span className="text-subtitle" aria-hidden="true">{destination.emoji}</span>}
        pagesIcon={<Link2 className="h-3.5 w-3.5" />} idPrefix="favorite-navigation"
        emptyText="Every page is already a favorite." botHint="Add a direct Chat or Voice favorite." roomy />
    </div> : <button type="button" onClick={() => setShowPicker(true)} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-1)] px-4 text-body font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--surface-2)] hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300"><Plus className="h-4 w-4" />Add favorite</button> : null}
  </div>;
}
