/**
 * What an open Playground page has saved (TASK-4926): one copy per item in this
 * window, shared by every frame showing it. A frame's changes go to the server
 * and to the other frames; changes from other windows and devices arrive on the
 * app stream as `playground_saved`, and app:resync repairs missed ones.
 *
 * The viewer decides which item a frame belongs to, so a page only ever reaches
 * its own data.
 */
import { useEffect, useState } from "react";
import { onAppEvent } from "@/lib/appEvents";
import { onAppResync } from "@/lib/appResync";
import { notify } from "@/lib/notifications/notify";
import { RequestError } from "@/lib/requestError";
import type { SavedChange } from "./frameStorage";

/** The backend's MAX_SAVED_CHARS (llm-bawt playground/store.py): keys and values together. */
export const MAX_SAVED_CHARS = 1_000_000;
/** At most this often, however fast the page writes. */
const SAVE_EVERY_MS = 500;
const RETRY_MS = 2_000;
const RETRY_MAX_MS = 30_000;
/** Browsers refuse a request that outlives its page above 64 KB. */
const KEEPALIVE_CHARS = 15_000;

/** Changes sent together. Sent again under the same number until the server answers. */
type Batch = { seq: number; changes: Map<string, string | null> };
/** With this many unanswered, later changes wait. One that was sent is never renumbered: it may have landed. */
const MAX_BATCHES = 10;

type Listener = (changes: SavedChange[]) => void;

/** This window, so it can tell its own saves from another's. */
const CLIENT = `w-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
/** Numbers this window's batches, so the server can skip one that already landed. */
let seq = 0;

export class SavedPage {
  readonly values = new Map<string, string>();
  /** The last save this copy includes; -1 until it is first read. */
  private version = -1;
  /** The latest save heard of. */
  private newest = -1;
  private reading: Promise<void> | null = null;
  private pending = new Map<string, string | null>();
  /** Sent, and not known to have landed. */
  private sent: Batch[] = [];
  private busy = false;
  /** This copy may differ from the server's even at the same save: read it again. */
  private unsure = false;
  /** The save that carried this window's last change to a key. */
  private own = new Map<string, number>();
  /** Others' changes to keys this window is still saving, with their save: whichever landed last wins. */
  private held = new Map<string, [value: string | null, version: number]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private readonly listeners = new Set<Listener>();
  private users = 0;
  private readonly stops: (() => void)[];

  constructor(readonly id: string, private readonly forget: () => void) {
    const leaving = () => this.sendLast();
    window.addEventListener("pagehide", leaving);
    this.stops = [
      onAppEvent("app:playground-saved", (detail) => this.receive(detail)),
      onAppResync(() => { this.send(); void this.read().catch(() => undefined); }),
      () => window.removeEventListener("pagehide", leaving),
    ];
  }

  hold(): () => void {
    this.users += 1;
    return () => { this.users -= 1; this.finish(); };
  }

  listen(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Resolves once the saved data is here; rejects when it can't be had. */
  ready(): Promise<void> {
    return this.version >= 0 ? Promise.resolve() : this.read();
  }

  /** The page changed one key. `from` is its own frame's listener, which has it already. */
  change(key: string, value: string | null, from: Listener): void {
    if (value === null) this.values.delete(key);
    else this.values.set(key, value);
    this.pending.set(key, value);
    this.tell([[key, value]], from);
    if (this.timer === null) this.send();
  }

  private tell(changes: SavedChange[], except?: Listener): void {
    if (!changes.length) return;
    for (const listener of this.listeners) if (listener !== except) listener(changes);
  }

  private url(): string {
    return `/api/playground/${encodeURIComponent(this.id)}/saved`;
  }

  private read(): Promise<void> {
    this.reading ??= this.readNow().finally(() => { this.reading = null; });
    return this.reading;
  }

  private async readNow(): Promise<void> {
    do {
      const repair = this.unsure;
      this.unsure = false;
      const { version, data } = await this.fetchSaved().catch((error: unknown) => { this.unsure ||= repair; throw error; });
      if (version < this.version || (version === this.version && !repair)) {
        this.unsure ||= repair;
        continue;
      }
      const next = new Map(Object.entries(data));
      this.version = version;
      const gone = [...new Set([...this.values.keys(), ...this.held.keys()])].filter((key) => !next.has(key));
      this.take([...next, ...gone.map((key): SavedChange => [key, null])], version);
    } while (this.unsure || this.newest > this.version);
  }

  private async fetchSaved(): Promise<{ version: number; data: Record<string, string> }> {
    const response = await fetch(this.url(), { cache: "no-store" });
    if (!response.ok) throw new RequestError(`Reading what the page saved failed (${response.status})`, response.status);
    return response.json();
  }

  /** Whether this window's own change to the key is still to be decided. */
  private saving(key: string): boolean {
    return this.pending.has(key) || this.sent.some((batch) => batch.changes.has(key));
  }

  /** Another window's changes, except where this one has since changed the same key. */
  private take(changes: SavedChange[], version: number): void {
    const fresh: SavedChange[] = [];
    for (const [key, value] of changes) {
      if (this.saving(key)) this.held.set(key, [value, version]);
      else if ((this.own.get(key) ?? 0) <= version && (this.values.get(key) ?? null) !== value) fresh.push([key, value]);
    }
    for (const [key, value] of fresh) {
      if (value === null) this.values.delete(key);
      else this.values.set(key, value);
    }
    this.tell(fresh);
  }

  /** These keys' saves are decided: what was held for them counts now, unless they are being saved again. */
  private release(keys: string[]): void {
    for (const key of keys) {
      const held = this.held.get(key);
      if (!held || this.saving(key)) continue;
      this.held.delete(key);
      this.take([[key, held[0]]], held[1]);
    }
  }

  private receive(detail: unknown): void {
    const frame = detail as { id?: unknown; version?: unknown; client?: unknown; changes?: Record<string, string | null> | null } | null;
    if (frame?.id !== this.id || typeof frame.version !== "number" || frame.version <= this.version) return;
    this.newest = Math.max(this.newest, frame.version);
    const mine = frame.client === CLIENT;
    if (this.version < 0 || frame.version > this.version + 1 || (!mine && !frame.changes)) {
      void this.read().catch(() => undefined);
      return;
    }
    this.version = frame.version;
    if (!mine) this.take(Object.entries(frame.changes!), frame.version);
  }

  private request(): Promise<Response> {
    const batches = this.sent.map(({ seq, changes }) => ({ seq, changes: Object.fromEntries(changes) }));
    const body = JSON.stringify({ client: CLIENT, batches });
    return fetch(this.url(), {
      method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: body.length < KEEPALIVE_CHARS,
    });
  }

  /** What waits joins what is sent; a closing window has no later chance, so it goes over the limit. */
  private pack(leaving: boolean): void {
    if (!this.pending.size || (!leaving && this.sent.length >= MAX_BATCHES)) return;
    this.sent.push({ seq: ++seq, changes: this.pending });
    this.pending = new Map();
  }

  private send(leaving = false): void {
    if (this.busy || !(this.pending.size || this.sent.length)) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const again = this.sent.length > 0;
    this.pack(leaving);
    const last = this.sent[this.sent.length - 1].seq;
    const keys = [...new Set(this.sent.flatMap((batch) => [...batch.changes.keys()]))];
    this.busy = true;
    const decided = () => { this.sent = this.sent.filter((batch) => batch.seq > last); };
    void this.request().then(async (response) => {
      if (response.ok) {
        const { version } = await response.json() as { version: number };
        this.failures = 0;
        decided();
        if (again) {
          // Some may have landed the first time, before another window's change: only the server knows.
          for (const key of keys) { this.own.delete(key); this.held.delete(key); }
          this.unsure = true;
          void this.read().catch(() => undefined);
        } else {
          for (const key of keys) this.own.set(key, version);
          this.release(keys);
        }
        return SAVE_EVERY_MS;
      }
      // Asking again won't change these: deleted, too much, or not something it can save.
      if (![400, 404, 410, 413, 422].includes(response.status)) throw new Error(String(response.status));
      decided();
      this.release(keys);
      notify.error("This page couldn't save your last change.", { dedupeKey: `playground-saved:${this.id}` });
      return SAVE_EVERY_MS;
    }).catch(() => {
      this.failures += 1;
      if (this.failures === 2) {
        notify.warning("This page can't save right now. It keeps trying while BawtHub is open.", { dedupeKey: `playground-saved:${this.id}` });
      }
      return Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (this.failures - 1));
    }).then((wait) => {
      this.busy = false;
      this.timer = setTimeout(() => { this.timer = null; this.send(); this.finish(); }, wait);
    });
  }

  /**
   * The window is going away: what still waits goes out now. With a save on its
   * way, that goes along, since this request may overtake it. Should the window
   * stay after all, the next send asks about both.
   */
  private sendLast(): void {
    if (!this.busy) return this.send(true);
    if (!this.pending.size) return;
    this.pack(true);
    void this.request().catch(() => undefined);
  }

  /** Closed everywhere and all saved: nothing left to keep it for. */
  private finish(): void {
    if (this.users || this.busy || this.sent.length || this.pending.size) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.stops.splice(0).forEach((stop) => stop());
    this.forget();
  }
}

const open = new Map<string, SavedPage>();

/** The window's copy of what this item saved. */
export function savedPage(id: string): SavedPage {
  let page = open.get(id);
  if (!page) {
    const made: SavedPage = new SavedPage(id, () => { if (open.get(id) === made) open.delete(id); });
    page = made;
    open.set(id, page);
  }
  return page;
}

/** An item's saved data while it is shown: null while it is being read. No id, nothing to read. */
export function useSavedPage(id: string | null): { page: SavedPage | null; failed: boolean; retry: () => void } {
  const [state, setState] = useState<{ id: string; page: SavedPage | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!id) return;
    let gone = false;
    const page = savedPage(id);
    const release = page.hold();
    page.ready().then(() => { if (!gone) setState({ id, page }); }, () => { if (!gone) setState({ id, page: null }); });
    return () => { gone = true; release(); };
  }, [id, attempt]);
  const now = state?.id === id ? state : null;
  return { page: now?.page ?? null, failed: now !== null && now.page === null, retry: () => { setState(null); setAttempt((n) => n + 1); } };
}
