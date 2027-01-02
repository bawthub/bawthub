"use client";

import { useId, useMemo, useState } from "react";
import { Select } from "@/lib/ui/Select";
import ContinuousDiffViewer, { type ContinuousDiffViewerProps } from "./ContinuousDiffViewer";
import DiffOverlay from "./DiffOverlay";
import { groupDiffEntries } from "./document";

/** Only opt in when each document group represents one repository. Chat
 * controls the selection so its title and whole-reply actions see the scope. */
export interface DiffDocumentModalProps extends Omit<ContinuousDiffViewerProps, "onClose" | "titleId" | "repoPicker"> {
  onClose: () => void;
  repoFilter?: true | { key: string | null; choose: (key: string | null) => void };
}

export default function DiffDocumentModal({ onClose, entries, repoFilter, ...viewerProps }: DiffDocumentModalProps) {
  const titleId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const [jump, setJump] = useState<ContinuousDiffViewerProps["jumpRequest"]>(null);
  const enabled = Boolean(repoFilter);
  const groups = useMemo(() => enabled ? groupDiffEntries(entries) : [], [entries, enabled]);
  const controlled = typeof repoFilter === "object" ? repoFilter : null;
  const active = groups.find(group => group.key === (controlled ? controlled.key : selected));
  const shown = useMemo(() => active ? active.items.map(item => item.entry) : entries, [active, entries]);
  const picker = groups.length > 1 && (
    <div className="shrink-0 px-2 py-1">
      <Select
        ariaLabel="Repository"
        value={active?.key ?? ""}
        options={[
          { value: "", label: "All repos" },
          ...groups.map(({ key, label, items }) => ({
            value: key, label, description: `${items.length} file${items.length === 1 ? "" : "s"}`,
          })),
        ]}
        menuMinWidth={220}
        triggerClassName="min-h-11"
        onChange={(key) => {
          const group = groups.find(item => item.key === key);
          const next = group?.key ?? null;
          if (controlled) controlled.choose(next);
          else setSelected(next);
          // Back to All keeps the file being read.
          if (group) setJump(last => ({ id: group.items[0].entry.id, nonce: (last?.nonce ?? 0) + 1, focus: false }));
        }}
      />
    </div>
  );
  return (
    <DiffOverlay titleId={titleId} onClose={onClose}>
      <ContinuousDiffViewer {...viewerProps} entries={shown} repoPicker={picker}
        jumpRequest={jump ?? viewerProps.jumpRequest} titleId={titleId} onClose={onClose} />
    </DiffOverlay>
  );
}
