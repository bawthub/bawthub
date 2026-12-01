"use client";

import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Input, Select, Textarea } from "@/lib/ui";
import {
  WORKING_MEMORY_STATUSES,
  isLinkItem,
  type WorkingMemoryDraft,
  type WorkingMemoryItem,
  type WorkingMemoryStatus,
} from "../_lib/workingMemory";

const STATUS_OPTIONS = WORKING_MEMORY_STATUSES.map((status) => ({
  value: status,
  label: status === "done" || status === "cancelled" ? `${status} (archives)` : status,
}));

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-0.5">
      <span className="text-caption uppercase tracking-[0.12em] text-white/35">
        {label}
        {hint && <span className="ml-1 normal-case tracking-normal text-white/25">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

/**
 * Form fields for one item. Caps are hints only: the server counts code points
 * after NFC, which a browser maxLength (UTF-16 units) can't match.
 */
export function WorkingMemoryItemEditor({
  item,
  draft,
  setDraft,
}: {
  item: WorkingMemoryItem;
  draft: WorkingMemoryDraft;
  setDraft: Dispatch<SetStateAction<WorkingMemoryDraft>>;
}) {
  const set = <K extends keyof WorkingMemoryDraft>(key: K, value: WorkingMemoryDraft[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));
  const link = isLinkItem(item);

  return (
    <div className="space-y-2">
      <Field label="Objective" hint="≤ 160">
        <Input value={draft.objective} onChange={(e) => set("objective", e.target.value)} />
      </Field>
      <div className="grid grid-cols-[minmax(0,1fr)_8rem] gap-2">
        <Field label="Status">
          <Select<WorkingMemoryStatus>
            value={draft.status}
            onChange={(value) => set("status", value)}
            options={STATUS_OPTIONS}
            size="sm"
          />
        </Field>
        <Field label="Priority" hint="blank = none">
          <Input value={draft.priority} inputMode="numeric" onChange={(e) => set("priority", e.target.value)} />
        </Field>
      </div>
      {!link && (
        <>
          <Field label="Next action" hint="≤ 400">
            <Textarea autoGrow minRows={2} value={draft.next_action}
              onChange={(e) => set("next_action", e.target.value)} />
          </Field>
          <Field label="Blockers" hint="one per line, ≤ 5 × 200">
            <Textarea autoGrow minRows={1} value={draft.blockers} onChange={(e) => set("blockers", e.target.value)} />
          </Field>
        </>
      )}
      <Field label="Checkpoint" hint="≤ 600">
        <Textarea autoGrow minRows={2} value={draft.checkpoint}
          onChange={(e) => set("checkpoint", e.target.value)} />
      </Field>
      {link && (
        <p className="text-caption text-white/35">
          Linked to {item.initiative_task_id}: next action and blockers live on the task.
        </p>
      )}
    </div>
  );
}
