"use client";

import clsx from "clsx";
import { Search } from "lucide-react";
import { useState } from "react";
import type { HomeTileSize } from "@/lib/homeWidgets";
import { pageOnHome, pagesMatching } from "@/lib/navigation/homePages";
import type { NavigationPayload } from "@/lib/navigation/types";
import { Input } from "@/lib/ui";
import { SegmentedControl } from "@/lib/ui/SegmentedControl";

const SIZES = [{ key: "compact", label: "Compact" }, { key: "full", label: "Full size" }] as const;

/** One size for every app tile, whatever the screen's width. */
export function TileSizeControl({ value, onChange }: { value: HomeTileSize; onChange: (size: HomeTileSize) => void }) {
  return (
    <div className="home-unit__size">
      <span aria-hidden="true">Tile size<small>All screens</small></span>
      <SegmentedControl label="Tile size on all screens" size="sm" items={SIZES} value={value} onChange={onChange} />
    </div>
  );
}

/** Every page Home can hold, checked when it has a tile. */
export function HomePagesPicker({ id, payload, onChange }: {
  id: string;
  payload: NavigationPayload;
  onChange: (key: string, label: string, on: boolean) => void;
}) {
  const [search, setSearch] = useState("");
  const pages = pagesMatching(payload.catalog, search);
  return (
    <div id={id} className="home-pages">
      <div className="home-pages__top">
        <div className="home-pages__search relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
          <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search pages" aria-label="Search pages" className="min-h-11 w-full pl-9" />
        </div>
        <p id={`${id}-how`} className="text-label text-slate-300">Choose which pages everyone sees on Home. Tile size is just for you.</p>
      </div>
      <div role="group" aria-label="Pages on Home" aria-describedby={`${id}-how`} className="home-pages__list">
        {pages.map((page) => {
          const on = pageOnHome(payload.home, page.key);
          return (
            <label key={page.key} title={page.description} className={clsx("home-pages__page", on && "home-pages__page--on")}>
              <span aria-hidden="true" className="home-pages__emoji">{page.emoji}</span>
              <span className="min-w-0 flex-1 truncate">{page.label}</span>
              <input type="checkbox" aria-label={page.label} checked={on} onChange={(event) => onChange(page.key, page.label, event.target.checked)} />
            </label>
          );
        })}
      </div>
      {pages.length ? null : <p className="p-2 text-label text-slate-300">No pages match. Try another name.</p>}
    </div>
  );
}
