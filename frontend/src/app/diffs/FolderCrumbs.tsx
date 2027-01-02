"use client";

import { Fragment, useState } from "react";
import { CopyPathButton } from "@/app/_components/PathDetail";
import { folderChain, parentFolder } from "./fileTreeApi";

const CRUMB = "flex min-h-11 min-w-11 max-w-full items-center justify-center rounded-md px-1 py-px [overflow-wrap:anywhere] pointer-fine:min-h-6 pointer-fine:min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70";

/**
 * A file's folders as links, from its repository down. Where there is no room
 * for all of them the outer ones wait behind "…".
 */
export default function FolderCrumbs({ repoLabel, path, copyPath, keep, openFolder, onOpen }: {
  repoLabel: string;
  /** The file, inside its repository. */
  path: string;
  copyPath?: string;
  /** How many of the innermost folders to show. */
  keep: number;
  /** The folder the Directory tab was opened at, if it is one of these. */
  openFolder?: string | null;
  onOpen: (folder: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const folders = folderChain(parentFolder(path));
  const hidden = folders.length > keep;
  const shown = hidden && !expanded ? folders.slice(-keep) : folders;
  return (
    <div className="group/path flex min-w-0 max-w-full flex-wrap items-center gap-x-px font-mono text-caption text-white/60">
      {hidden && (
        <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
          aria-label={expanded ? "Hide parent folders" : "Show parent folders"} title={`${repoLabel}/${path}`}
          className={`${CRUMB} hover:bg-white/10 hover:text-white`}>{expanded ? "‹" : "…"}</button>
      )}
      {shown.map((folder, index) => {
        const place = folder ? `${repoLabel}/${folder}` : repoLabel;
        return (
          <Fragment key={folder}>
            {(index > 0 || (hidden && !expanded)) && <span aria-hidden className="text-white/35">/</span>}
            <button type="button" onClick={() => onOpen(folder)} aria-label={`Open folder ${place}`} title={`Open folder ${place}`}
              className={`${CRUMB} underline decoration-sky-300/35 underline-offset-[3px] hover:bg-sky-300/10 hover:text-white ${
                openFolder === folder ? "bg-sky-400/15 text-sky-100" : "text-sky-200/90"}`}>
              {folder.slice(folder.lastIndexOf("/") + 1) || repoLabel}
            </button>
          </Fragment>
        );
      })}
      {copyPath && <CopyPathButton text={copyPath} />}
    </div>
  );
}
