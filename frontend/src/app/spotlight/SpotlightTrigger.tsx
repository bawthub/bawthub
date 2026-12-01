"use client";

/**
 * SpotlightTrigger — compact global-search button for the app nav.
 */

import { Search } from "lucide-react";
import { useSpotlight } from "./SpotlightContext";

export default function SpotlightTrigger() {
  const { open } = useSpotlight();

  return (
    <button
      type="button"
      onClick={open}
      aria-label="Open global search"
      title="Search"
      className="relative inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-xl border border-white/6 bg-white/[0.02] text-white/70 transition-all hover:border-white/12 hover:bg-white/[0.05] hover:text-white"
    >
      <Search className="h-4 w-4" aria-hidden />
    </button>
  );
}
