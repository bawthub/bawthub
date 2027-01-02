"use client";

import { useMemo, useState } from "react";
import { Button, DiscardPrompt } from "@/lib/ui";
import { useBots } from "@/lib/useBots";
import type { BotKind } from "./api";
import { flip, indexCatalog, KIND_LABEL, listDiff, longestList, number, plural, tokensOf } from "./model";
import { ToolPicker } from "./ToolPicker";
import { useSaveList, useSharedLists, useToolCatalog } from "./useReadyTools";

/** The default list for every bot of a kind: a draft, saved with its own button because it reaches them all. */
export function DefaultToolsPicker({ kind, saved, onClose }: { kind: BotKind; saved: readonly string[]; onClose: () => void }) {
  // What it was opened on: a save sends only the difference.
  const [before] = useState(saved);
  const [draft, setDraft] = useState(saved);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const target = { kind: "default", slug: kind } as const;
  const lists = useSharedLists();
  const { bots } = useBots({ includeInactive: true });
  const save = useSaveList();
  const catalog = useToolCatalog(target);
  const index = useMemo(() => indexCatalog(catalog.data), [catalog.data]);
  const diff = listDiff(before, draft);
  const dirty = diff.add.length + diff.remove.length > 0;
  const longest = lists.data ? longestList(target, draft, lists.data, bots) : null;
  const full = !!lists.data && longest!.count >= lists.data.max;
  const said = [diff.add.length && `${diff.add.length} added`, diff.remove.length && `${diff.remove.length} removed`].filter(Boolean).join(", ");
  const most = !full ? "" : longest!.bot && longest!.count > draft.length
    ? `${longest!.bot.name} has ${longest!.count} with its tags, the most a bot can have` : "That’s the most a bot can have";

  const requestClose = () => {
    if (save.isPending) return;
    if (confirmDiscard) setConfirmDiscard(false);
    else if (dirty) setConfirmDiscard(true);
    else onClose();
  };

  return (
    <ToolPicker target={target} title={`Default tools for all ${KIND_LABEL[kind]}`} heading="On the list now" first={before} pickedWord="picked"
      tally={<>Every one of your {KIND_LABEL[kind]} gets these. <span className="tabular-nums">{plural(draft.length, "tool")} · ≈{number(tokensOf(draft, index))} tokens in every message.</span></>}
      footer={confirmDiscard ? <DiscardPrompt buttonClassName="min-h-11" onDiscard={onClose} onKeep={() => setConfirmDiscard(false)} /> : <>
        <span role="status" className={`min-w-0 grow-[999] basis-72 text-caption ${save.error ? "text-red-300" : dirty || full ? "text-amber-200" : "text-white/60"}`}>
          {save.error ? `Not saved: ${save.error.message}` : [dirty ? `${said}, not saved` : full ? "" : "Nothing changes until you save", most].filter(Boolean).join(". ")}
        </span>
        <Button variant="secondary" className="min-h-11" disabled={save.isPending} onClick={requestClose}>Cancel</Button>
        <Button variant="primary" className="min-h-11 grow" disabled={!dirty} loading={save.isPending}
          onClick={() => save.mutate({ target, ...diff }, { onSuccess: onClose })}>Save for all {KIND_LABEL[kind]}</Button>
      </>}
      picked={draft} full={full} onToggle={(name) => { save.reset(); setConfirmDiscard(false); setDraft((list) => flip(list, name)); }} onClose={requestClose} />
  );
}
