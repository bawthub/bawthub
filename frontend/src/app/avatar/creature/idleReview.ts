import type { NowPlaying } from "../../../lib/avatarClipTuning";
import type { PrivateIdles } from "./privateIdles";

/** The body whose clips are being reviewed. */
export interface ReviewedBody {
  nowPlaying(): NowPlaying | null;
  /** The model's own idle pack, once loaded. */
  pack(): PrivateIdles | undefined;
  /** The shared idle clips this body can show. */
  sharedIdles(): { clipId: string; label: string }[];
  hasShared(clipId: string): boolean;
  /** If the body is idle, choose its shared idle again (a hold started or ended). */
  chooseIdle(): void;
}

/** What played, and holding one idle clip, for the person watching and rating clips. */
export class IdleReview {
  private last: NowPlaying | null = null;
  private before: NowPlaying | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly history: NowPlaying[] = [];
  /** A shared idle clip held for review (TASK-3626), rather than one of the idle pack's. */
  heldShared: string | null = null;

  constructor(private readonly body: ReviewedBody) {}

  /** The clip that showed before the current one (for "it was the one before" votes); null until something changed. */
  previousClip(): NowPlaying | null {
    return this.before;
  }

  /** Call every frame, once what plays has settled, so no change is missed. */
  note(): void {
    const now = this.body.nowPlaying();
    if (!now || (now.clipId === this.last?.clipId && now.slot === this.last.slot)) return;
    if (this.last && now.clipId !== this.last.clipId) this.before = this.last;
    this.last = now;
    // Only what played on its own: a clip held for review isn't history.
    if (now.slot === "idle" && !this.heldId && this.history.at(-1)?.clipId !== now.clipId) {
      this.history.push(now);
      if (this.history.length > 50) this.history.shift();
    }
    for (const listener of this.listeners) listener();
  }

  /** The idle pack loaded or went away: shared idle clips seen until now can't be stepped back to through it (TASK-3626). */
  packChanged(): void {
    this.history.length = 0;
    for (const listener of this.listeners) listener();
  }

  /** Fires when the clip nowPlaying() reports changes (TASK-3626). Returns an unsubscribe. */
  onShownChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The idle clips that played on their own, oldest first (up to 50). */
  idleHistory(): NowPlaying[] {
    // Only clips Back can hold: with a pack, a shared idle seen while it faded is skipped.
    const pack = this.body.pack();
    const own = pack && new Set(pack.clips.map((c) => c.id));
    return own ? this.history.filter((c) => own.has(c.clipId)) : [...this.history];
  }

  /** Every idle clip this body can show, in catalog order: the idle pack's, else the shared ones. */
  idleClips(): { clipId: string; label: string }[] {
    return this.body.pack()?.clips.map(({ id, label }) => ({ clipId: id, label })) ?? this.body.sharedIdles();
  }

  /** The idle clip held for review, or null when the selector chooses. */
  get heldId(): string | null {
    return this.body.pack()?.heldId ?? this.heldShared;
  }

  /**
   * TASK-3626: replay one idle clip until released with null, so it can be
   * watched and rated. It shows whenever the body is idle; talking still wins.
   * TASK-3642: with an idle pack, the shared idle under it can be held too;
   * the pack then stays faded out, so exactly that clip shows.
   */
  holdIdle(clipId: string | null): boolean {
    const pack = this.body.pack();
    if (pack) {
      if (clipId === null || pack.hold(clipId)) {
        if (clipId === null) pack.hold(null);
        if (this.heldShared === null) return true;
        this.heldShared = null;
        this.body.chooseIdle();
        return true;
      }
      if (!this.body.hasShared(clipId)) return false;
      pack.hold(null);
    } else if (clipId !== null && !this.body.hasShared(clipId)) return false;
    if (clipId === null && this.heldShared === null) return true;
    this.heldShared = clipId;
    this.body.chooseIdle();
    return true;
  }
}
