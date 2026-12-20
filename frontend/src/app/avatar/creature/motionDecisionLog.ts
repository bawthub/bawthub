import type { ClipTuningRow, MotionDecision } from "../../../lib/avatarClipTuning";

/** Send once this many decisions are waiting, or FLUSH_AFTER_MS after the first. */
const BATCH = 25;
const FLUSH_AFTER_MS = 30_000;

/**
 * The selector's decisions for one model, sent to the decision log in small
 * batches (TASK-3590). Best effort: a failed send is dropped, never retried,
 * so the viewer never waits on it.
 */
export class MotionDecisionLog {
  private pending: MotionDecision[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly modelPath: string, private readonly send: typeof fetch = (...a) => fetch(...a)) {}

  add(d: MotionDecision): void {
    this.pending.push(d);
    if (this.pending.length >= BATCH) this.flush();
    else if (!this.timer) this.timer = setTimeout(() => this.flush(), FLUSH_AFTER_MS);
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending.length) return;
    const decisions = this.pending;
    this.pending = [];
    void this.send("/api/avatar/motion-decisions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelPath: this.modelPath, decisions }),
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => undefined);
  }
}

/** The model's stored clip tuning (vetoes, speeds); empty when unavailable. */
export async function loadClipTuning(modelPath: string, signal: AbortSignal): Promise<ClipTuningRow[]> {
  try {
    const res = await fetch(`/api/avatar/clip-tuning?model=${encodeURIComponent(modelPath)}`, { signal, credentials: "same-origin" });
    if (!res.ok) return [];
    const body = (await res.json()) as { rows?: ClipTuningRow[] };
    return Array.isArray(body.rows) ? body.rows : [];
  } catch { return []; }
}
