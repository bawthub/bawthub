"use client";

import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button, Notice, useSaveSection } from "@/lib/ui";
import {
  WORKING_MEMORY_DELETE_COPY,
  WORKING_MEMORY_PURGE_COPY,
  changedFields,
  draftChanges,
  isLinkItem,
  rebaseDraft,
  toDraft,
  type WorkingMemoryChanges,
  type WorkingMemoryDraft,
  type WorkingMemoryItem,
} from "../_lib/workingMemory";
import type { WorkingMemoryDeletion, WorkingMemoryResult, WorkingMemoryUpdate } from "../_lib/workingMemoryApi";
import { WorkingMemoryItemEditor } from "./WorkingMemoryItemEditor";
import { toEpochMs } from "@/lib/dates";

const STATUS_TONE: Record<WorkingMemoryItem["status"], string> = {
  planned: "border-white/15 text-white/60",
  active: "border-cyan-300/30 text-cyan-200",
  blocked: "border-amber-300/35 text-amber-200",
  done: "border-emerald-300/30 text-emerald-200",
  cancelled: "border-white/15 text-white/45",
};

function formatTime(iso: string | null): string {
  if (!iso) return "";
  const at = toEpochMs(iso);
  return at === null ? iso : new Date(at).toLocaleString();
}

type Mode = "view" | "edit" | "confirm-delete" | "confirm-purge";

interface Conflict {
  current: WorkingMemoryItem;
  fields: string[];
}

export function WorkingMemoryItemCard({
  item,
  flat = false,
  onUpdate,
  onAccept,
  onRemove,
}: {
  item: WorkingMemoryItem;
  /** A plain row in a divided list instead of a card of its own. */
  flat?: boolean;
  onUpdate: (item: WorkingMemoryItem, expectedRevision: number, changes: WorkingMemoryChanges) =>
    Promise<WorkingMemoryResult<WorkingMemoryUpdate>>;
  onAccept: (item: WorkingMemoryItem) => void;
  onRemove: (item: WorkingMemoryItem, hard: boolean) => Promise<WorkingMemoryResult<WorkingMemoryDeletion>>;
}) {
  const [mode, setMode] = useState<Mode>("view");
  // The revision the edit is based on; a 409 moves it only when the user chooses.
  const [base, setBase] = useState<WorkingMemoryItem>(item);
  const [draft, setDraft] = useState<WorkingMemoryDraft>(() => toDraft(item));
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const removed = Boolean(item.removed_at);
  const quiet = flat ? "text-white/60" : "text-white/30";
  const actionSize = flat ? "h-11 w-11" : undefined;

  const startEdit = () => {
    setBase(item);
    setDraft(toDraft(item));
    setConflict(null);
    setError(null);
    setMode("edit");
  };

  const close = () => {
    setConflict(null);
    setError(null);
    setMode("view");
  };

  // Leaving the editor: show the newest revision this card saw in a conflict.
  // It was held back while editing so a view change couldn't unmount the draft.
  const cancel = () => {
    const latest = conflict?.current ?? base;
    close();
    if (latest.revision > item.revision) onAccept(latest);
  };

  // Saved from this row; leaving the page or switching bots asks first.
  const edits = mode === "edit" ? draftChanges(base, draft) : null;
  useSaveSection({ dirty: !!edits && (!edits.ok || Object.keys(edits.changes).length > 0), discard: cancel });

  const save = async () => {
    const result = draftChanges(base, draft);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (Object.keys(result.changes).length === 0) {
      cancel();
      return;
    }
    setBusy(true);
    setError(null);
    const response = await onUpdate(base, base.revision, result.changes);
    setBusy(false);
    if (response.ok) {
      close();
    } else if (response.refusal.code === "revision_conflict" && response.item) {
      setConflict({ current: response.item, fields: changedFields(base, response.item) });
    } else {
      setError(response.refusal.message);
    }
  };

  const takeCurrent = () => {
    if (!conflict) return;
    setBase(conflict.current);
    setDraft(toDraft(conflict.current));
    setConflict(null);
  };

  const keepMine = () => {
    if (!conflict) return;
    setDraft(rebaseDraft(base, draft, conflict.current));
    setBase(conflict.current);
    setConflict(null);
  };

  const confirmRemove = async (hard: boolean) => {
    setBusy(true);
    setError(null);
    const response = await onRemove(item, hard);
    setBusy(false);
    if (response.ok) setMode("view");
    else setError(response.refusal.message);
  };

  return (
    <li className={flat ? "space-y-1.5 py-2" : "rounded-lg border border-white/10 bg-white/[0.02] p-2.5 space-y-1.5"}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-label leading-snug text-white/90 break-words">{item.objective}</p>
          <div className="flex flex-wrap items-center gap-1.5 text-caption">
            <span className={`${flat ? "capitalize" : "rounded-md border px-1.5 py-px"} ${STATUS_TONE[item.status]}`}>{item.status}</span>
            {item.priority !== null && <span className="text-white/45">P{item.priority}</span>}
            {isLinkItem(item) && (
              <span className="rounded-md border border-violet-300/30 px-1.5 py-px text-violet-200">
                {item.task_short_id || item.initiative_task_id}
              </span>
            )}
            <span className={quiet}>r{item.revision}</span>
            <span className={quiet}>updated {formatTime(item.updated_at)}</span>
            {removed && <span className="text-red-300/70">removed {formatTime(item.removed_at)}</span>}
          </div>
        </div>
        {mode === "view" && (
          <div className="flex shrink-0 gap-1">
            {!removed && (
              <Button variant="icon" size="sm" title="Edit" aria-label="Edit item" className={actionSize} onClick={startEdit}>
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              variant="icon"
              size="sm"
              className={actionSize}
              title={removed ? "Purge" : "Delete"}
              aria-label={removed ? "Purge item" : "Delete item"}
              onClick={() => { setError(null); setMode(removed ? "confirm-purge" : "confirm-delete"); }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </div>

      {mode !== "edit" && (
        <div className="space-y-1 text-caption text-white/70">
          {item.next_action && <p><span className="text-white/40">Next: </span>{item.next_action}</p>}
          {item.blockers.length > 0 && (
            <ul className="list-disc pl-4 text-amber-100/80">
              {item.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}
            </ul>
          )}
          {item.checkpoint && <p className="text-white/50"><span className="text-white/35">Checkpoint: </span>{item.checkpoint}</p>}
          {item.refs.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {item.refs.map((ref, index) => (
                <span key={index} title={ref.excerpt ?? undefined} className="rounded-md bg-white/5 px-1.5 py-px text-caption text-white/55">
                  {ref.kind}:{ref.id}{ref.label ? ` · ${ref.label}` : ""}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {mode === "edit" && (
        <>
          {conflict && (
            <Notice tone="warning" size="sm" live action={<>
              <Button size="sm" variant="secondary" onClick={takeCurrent}>Use current values</Button>
              <Button size="sm" variant="secondary" onClick={keepMine}>Keep my edits</Button>
            </>}>
              <p>
                This item changed while you were editing (now r{conflict.current.revision}
                {conflict.fields.length ? `; changed: ${conflict.fields.join(", ")}` : ""}). Nothing was saved.
              </p>
            </Notice>
          )}
          <fieldset disabled={busy} className="min-w-0"><WorkingMemoryItemEditor draft={draft} setDraft={setDraft} /></fieldset>
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="secondary" onClick={cancel} disabled={busy}>Cancel</Button>
            <Button size="sm" variant="primary" onClick={() => void save()} loading={busy} disabled={Boolean(conflict)}>
              Save
            </Button>
          </div>
        </>
      )}

      {(mode === "confirm-delete" || mode === "confirm-purge") && (
        <div className="rounded-md border border-red-400/25 bg-red-400/[0.06] p-2 text-caption text-red-100/90 space-y-1.5">
          <p>{mode === "confirm-delete" ? WORKING_MEMORY_DELETE_COPY : WORKING_MEMORY_PURGE_COPY}</p>
          {mode === "confirm-delete" && <p className="text-red-100/60">A delete is final; it can't be restored.</p>}
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="secondary" onClick={cancel} disabled={busy}>Cancel</Button>
            <Button size="sm" variant="danger" loading={busy} onClick={() => void confirmRemove(mode === "confirm-purge")}>
              {mode === "confirm-delete" ? "Delete" : "Purge"}
            </Button>
          </div>
        </div>
      )}

      {error && <p className="text-caption text-red-300">{error}</p>}
    </li>
  );
}
