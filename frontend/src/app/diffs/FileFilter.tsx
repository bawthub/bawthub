"use client";

import { useRef, type RefObject } from "react";
import { Search, X } from "lucide-react";

/** The filter box over a file list. Escape empties it before it closes anything. */
export default function FileFilter({ value, onChange, label, placeholder, inputRef }: {
  value: string; onChange: (value: string) => void; label: string; placeholder: string;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const ownRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? ownRef;
  return (
    <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg bg-slate-950/60 px-2 focus-within:ring-2 focus-within:ring-sky-400/60">
      <Search aria-hidden className="h-4 w-4 shrink-0 text-white/40" />
      <span className="sr-only">{label}</span>
      <input
        ref={ref}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.stopPropagation();
            onChange("");
          }
        }}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-reading text-white/90 outline-none placeholder:text-white/35 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          onClick={() => { onChange(""); ref.current?.focus(); }}
          aria-label="Clear file filter"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-white/50 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      )}
    </label>
  );
}
