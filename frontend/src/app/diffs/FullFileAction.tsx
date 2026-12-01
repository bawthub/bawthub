"use client";

import { useMemo, useState } from "react";
import { FileText } from "lucide-react";
import type { DiffDocumentEntry } from "./document";
import { diffFullFileSource } from "./fullFileSource";
import FullFileModal from "./FullFileModal";

/** Same entry point for live Repos, saved conversation edits and task commits. */
export default function FullFileAction({ entry }: { entry: DiffDocumentEntry }) {
  const [open, setOpen] = useState(false);
  const source = useMemo(() => diffFullFileSource(entry), [entry]);
  return <>
    <button type="button" aria-label={`Open full file: ${entry.path}`} title="Open full file (source labelled in viewer)"
      onClick={() => setOpen(true)}
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-sky-100/70 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400">
      <FileText aria-hidden className="h-4 w-4" />
    </button>
    {open && <FullFileModal source={source} onClose={() => setOpen(false)} />}
  </>;
}
