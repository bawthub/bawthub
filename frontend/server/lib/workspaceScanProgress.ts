/**
 * In-process progress for the Repos page's slow scans (TASK-2032).
 *
 * Each running scan registers a small record; the page reads it once from
 * GET /api/repos/workspace/progress, then follows changes on the workspace
 * event stream (TASK-2109).
 * Records hold repo names and counts only, and disappear when the scan ends.
 */
export type ScanKind = "list" | "status" | "provenance";

export type ScanProgress = {
  id: string;
  kind: ScanKind;
  /** Short phase name, e.g. "Scanning" or "Matching turns". */
  phase: string;
  /** What is being worked on now, e.g. a repo name. */
  label: string;
  done: number;
  /** 0 while the amount of work is not yet known. */
  total: number;
  startedAt: string;
};

const active = new Map<string, ScanProgress>();
let sequence = 0;
const listeners = new Set<() => void>();

/** Called after any scan starts, moves or ends (TASK-2109: the Repos event stream). */
export function onScanChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function changed(): void {
  for (const listener of listeners) {
    try { listener(); } catch { /* one stream's failure never stops a scan */ }
  }
}

export type ScanTracker = {
  set(patch: Partial<Pick<ScanProgress, "phase" | "label" | "done" | "total">>): void;
  step(label?: string): void;
  total(): number;
  end(): void;
};

export function beginScan(kind: ScanKind, phase: string, total = 0): ScanTracker {
  const id = `${kind}-${++sequence}`;
  const record: ScanProgress = { id, kind, phase, label: "", done: 0, total, startedAt: new Date().toISOString() };
  active.set(id, record);
  changed();
  return {
    set(patch) {
      Object.assign(record, patch);
      changed();
    },
    step(label) {
      record.done += 1;
      if (label !== undefined) record.label = label;
      changed();
    },
    total() {
      return record.total;
    },
    end() {
      if (active.delete(id)) changed();
    },
  };
}

export function activeScans(): ScanProgress[] {
  return [...active.values()].map((scan) => ({ ...scan }));
}
