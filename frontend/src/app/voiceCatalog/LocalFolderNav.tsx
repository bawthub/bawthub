"use client";

import { ChevronRight, Folder, HardDrive, Loader2 } from "lucide-react";
import { breadcrumbs } from "./localVoiceLibrary";
import type { LocalVoiceLibrary } from "./useLocalVoiceLibrary";

/**
 * Breadcrumb and subfolders of the local voice library's current folder
 * (TASK-2133). The caller renders the folder's WAVs with its own rows.
 */
export default function LocalFolderNav({ library, query = "", onNavigate }: {
  library: LocalVoiceLibrary;
  /** Narrows the subfolders shown, like the file rows below. */
  query?: string;
  /** Called before moving, e.g. to stop playback or Scan. */
  onNavigate?: () => void;
}) {
  const go = (path: string) => { onNavigate?.(); library.open(path); };
  const q = query.trim().toLowerCase();
  const folders = q ? library.folders.filter((f) => f.name.toLowerCase().includes(q)) : library.folders;
  const crumb = "inline-flex min-h-11 items-center rounded-md px-1.5 text-caption focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";

  return (
    <div className="space-y-2 px-2 pb-2">
      <nav aria-label="Library folder" className="flex flex-wrap items-center gap-0.5 text-white/70">
        <button type="button" onClick={() => go("")} aria-current={library.path === "" ? "page" : undefined}
          className={`${crumb} gap-1.5 ${library.path === "" ? "text-white" : "hover:text-white"}`}>
          <HardDrive className="h-3.5 w-3.5" /> Local
        </button>
        {breadcrumbs(library.path).map((c) => (
          <span key={c.path} className="inline-flex items-center">
            <ChevronRight className="h-3 w-3 text-white/35" aria-hidden />
            <button type="button" onClick={() => go(c.path)} aria-current={c.path === library.path ? "page" : undefined}
              className={`${crumb} ${c.path === library.path ? "text-white" : "hover:text-white"}`}>
              {c.name}
            </button>
          </span>
        ))}
        {library.loading && <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin text-white/50" aria-label="Loading folder" />}
      </nav>
      {library.error ? (
        <p role="alert" className="text-caption text-rose-200">{library.error}</p>
      ) : !library.available ? (
        <p className="text-caption text-white/60">No local voice library is mounted. Set its folder under Voice › Voices.</p>
      ) : folders.length > 0 && (
        <ul className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3" aria-label="Folders">
          {folders.map((f) => (
            <li key={f.path}>
              <button type="button" onClick={() => go(f.path)}
                className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-white/10 px-3 text-left text-label text-white/85 hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
                <Folder className="h-4 w-4 shrink-0 text-amber-200/80" />
                <span className="truncate">{f.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
