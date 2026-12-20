import { DEFAULT_TUNING, type ClipSlot, type ClipTuning, type MotionDecision } from "../../../lib/avatarClipTuning";

/**
 * The one place the avatar's motion is chosen (TASK-3590, stage 1 of learned
 * avatar motion). Context goes in (conversation slot, phrase cue, classifier
 * pick, speech energy, what played recently); a scored choice comes out with
 * its playback speed and the reasons, and every choice is reported to the
 * decision log. Weights are hand-tuned constants here; stage 2 replaces
 * `score` with a model trained on the decision log and the viewer's votes,
 * behind the same interface.
 *
 * Candidates are anything with metadata: base clips, gesture clips, a model's
 * own idle pack and the head/gaze mix-ins. Nothing here is per character.
 */

/** What a candidate is, for scoring. */
export type CandidateKind = "base" | "gesture" | "pidle" | "mixin";

export interface Candidate {
  /** Stable id within the model (votes and vetoes use it). */
  id: string;
  label: string;
  kind: CandidateKind;
  /** Body region it drives. */
  region: "full" | "upper" | "head";
  /** Seconds (one pass). */
  length: number;
  /** Slots it may be chosen for. */
  slots: ClipSlot[];
  /** 0..1, how much it moves relative to its library (0.5 = the library's median). */
  movement: number;
  /** Hand prior per slot (default 1). */
  weight?: Partial<Record<ClipSlot, number>>;
  /** What a gesture or mix-in expresses (phrase cue tags, "energetic"...). */
  tags?: readonly string[];
  /** Compact motion summary; candidates with close features look alike. */
  features?: Float32Array;
}

export interface SelectContext {
  slot: ClipSlot;
  /** Phrase cue for this moment (gesture rules). */
  cue?: string | null;
  /** Whole-reply classifier pick, as a gesture tag. */
  classifier?: string | null;
  /** Speech energy 0..1 (how long the voice has been loud). */
  energy?: number;
  /** Offer "nothing" as a choice scored like the others. */
  allowNone?: boolean;
  /** Extra score per candidate id (e.g. a library order hint). */
  bias?: Record<string, number>;
}

export interface Choice {
  candidate: Candidate | null;
  speed: number;
  why: string;
  decision: MotionDecision;
}

/** Hand-tuned weights (stage 1). Scores are additive; selection samples softmax(score / TEMPERATURE). */
export const WEIGHTS = {
  /** Standing-still slots: reward calm clips, by (1 - movement). */
  calm: { idle: 2.4, listening: 1.6, thinking: 1.2 } as Partial<Record<ClipSlot, number>>,
  /** Talking: penalty per unit distance from the movement the voice calls for. */
  talkFit: 1.5,
  /** Gesture matches the phrase cue. */
  cue: 2.5,
  /** Gesture matches the whole-reply classifier pick. */
  classifier: 1.2,
  /** "energetic" clips need a loud voice: penalty scaled by (1 - energy). */
  energetic: 2.5,
  /** Recently played and similar candidates: penalty at full similarity, just played. */
  repeat: 3.2,
  /** How fast the repeat penalty fades (seconds). */
  repeatTau: 90,
  /** Score of choosing nothing (when allowed). */
  none: 0,
};
export const TEMPERATURE = 0.45;
/** Idle-slot speed easing: clips that move more than the median play a little slower standing still. */
const CALM_SPEED = 0.35;
/** Most history entries remembered (and saved across reloads). */
const HISTORY_MAX = 40;
/** History older than this is forgotten (seconds). */
const HISTORY_MAX_AGE = 600;

export interface HistoryEntry { id: string; at: number }

export interface SelectorOptions {
  random?: () => number;
  /** Seconds; wall time by default so history survives a reload. */
  now?: () => number;
  /** Receives every decision. */
  onDecision?: (d: MotionDecision) => void;
  history?: HistoryEntry[];
}

export class MotionSelector {
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly tuning = new Map<string, ClipTuning>();
  private readonly byId = new Map<string, Candidate>();
  private readonly scale = new Map<CandidateKind, number>();
  private history: HistoryEntry[];
  onDecision?: (d: MotionDecision) => void;

  constructor(options: SelectorOptions = {}) {
    this.random = options.random ?? Math.random;
    this.now = options.now ?? (() => Date.now() / 1000);
    this.onDecision = options.onDecision;
    this.history = (options.history ?? []).filter(h => typeof h?.id === "string" && Number.isFinite(h.at)).slice(-HISTORY_MAX);
  }

  /**
   * Register a library of candidates. Similarity is scaled per kind from the
   * spread of the library's own features, so any rig and any clip set work.
   */
  register(candidates: Candidate[]): void {
    for (const c of candidates) this.byId.set(c.id, c);
    const kinds = new Set(candidates.map(c => c.kind));
    for (const kind of kinds) {
      const all = [...this.byId.values()].filter(c => c.kind === kind && c.features);
      if (all.length < 2) continue;
      // Each clip's distance to its closest other clip. Their geometric mean is
      // the library's typical nearest-neighbour gap (similarity 0.5 there); a
      // pair much closer than that is a look-alike, and a few twins don't
      // shrink the scale the way a median or percentile would.
      const nearest = all.map((c, i) => Math.min(...all.filter((_, j) => j !== i).map(o => distance(c.features!, o.features!))));
      const logMean = nearest.reduce((sum, d) => sum + Math.log(Math.max(d, 1e-6)), 0) / nearest.length;
      this.scale.set(kind, Math.max(1e-6, Math.exp(logMean)));
    }
  }

  candidate(id: string): Candidate | undefined { return this.byId.get(id); }

  setTuning(id: string, tuning: ClipTuning): void { this.tuning.set(id, tuning); }
  tuningFor(id: string): ClipTuning { return this.tuning.get(id) ?? DEFAULT_TUNING; }

  get recent(): readonly HistoryEntry[] { return this.history; }

  /** Similarity 0..1 of two candidates: 1 for the same clip, by features within a kind. */
  similarity(a: Candidate, b: Candidate): number {
    if (a.id === b.id) return 1;
    if (a.kind !== b.kind || !a.features || !b.features) return 0;
    const s = this.scale.get(a.kind) ?? 1;
    const d = distance(a.features, b.features) / s;
    return Math.exp(-d * d * 0.7);
  }

  /** Repeat penalty from what played recently, by similarity and age. */
  repeatPenalty(c: Candidate, now = this.now()): number {
    let p = 0;
    for (const h of this.history) {
      const prev = this.byId.get(h.id);
      if (!prev) continue;
      const age = Math.max(0, now - h.at);
      p = Math.max(p, this.similarity(c, prev) * Math.exp(-age / WEIGHTS.repeatTau));
    }
    return p;
  }

  /** Score one candidate for a context, with the terms that made it up. */
  score(c: Candidate, ctx: SelectContext, now = this.now()): { score: number; terms: Record<string, number> } | null {
    if (!c.slots.includes(ctx.slot)) return null;
    if (this.tuningFor(c.id).vetoedSlots.includes(ctx.slot)) return null;
    const terms: Record<string, number> = {};
    const prior = c.weight?.[ctx.slot] ?? 1;
    terms.prior = Math.log(Math.max(prior, 1e-3));
    const calm = WEIGHTS.calm[ctx.slot];
    if (calm) terms.calm = calm * (1 - c.movement);
    if (ctx.slot === "talking") {
      const want = 0.35 + 0.5 * (ctx.energy ?? 0);
      terms.fit = -WEIGHTS.talkFit * Math.abs(c.movement - want);
    }
    if (c.tags?.includes("energetic")) terms.energetic = -WEIGHTS.energetic * (1 - (ctx.energy ?? 0));
    if (ctx.cue || ctx.classifier) {
      const cue = !!ctx.cue && !!c.tags?.includes(ctx.cue);
      const cls = !!ctx.classifier && !!c.tags?.includes(ctx.classifier);
      // A gesture plays only for a reason: it must match the cue or the classifier.
      if (ctx.slot === "gesture" && !cue && !cls) return null;
      if (cue) terms.cue = WEIGHTS.cue;
      if (cls) terms.classifier = WEIGHTS.classifier;
    } else if (ctx.slot === "gesture") {
      return null;
    }
    const rep = this.repeatPenalty(c, now);
    if (rep > 0.01) terms.repeat = -WEIGHTS.repeat * rep;
    if (ctx.bias?.[c.id]) terms.bias = ctx.bias[c.id];
    const score = Object.values(terms).reduce((a, b) => a + b, 0);
    return { score, terms };
  }

  /** Playback speed for a candidate in a slot: the stored multiplier, eased for busy clips standing still. */
  speedFor(c: Candidate, slot: ClipSlot): number {
    const stored = this.tuningFor(c.id).speed;
    const still = slot === "idle" || slot === "listening" || slot === "thinking";
    const ease = still && c.kind !== "mixin" ? 1 - CALM_SPEED * Math.max(0, c.movement - 0.5) : 1;
    return Math.round(stored * ease * 100) / 100;
  }

  /**
   * Choose among `pool` (ids, or every registered candidate of the slot when
   * omitted). Records the choice in the history and reports the decision.
   */
  choose(ctx: SelectContext, pool?: readonly string[], kind: "clip" | "mixin" = "clip", signals?: Record<string, string | number>): Choice {
    const now = this.now();
    const list = (pool ? pool.map(id => this.byId.get(id)).filter((c): c is Candidate => !!c) : [...this.byId.values()]);
    const scored: { c: Candidate | null; score: number; terms: Record<string, number> }[] = [];
    for (const c of list) {
      const s = this.score(c, ctx, now);
      if (s) scored.push({ c, ...s });
    }
    if (ctx.allowNone) scored.push({ c: null, score: WEIGHTS.none, terms: { none: WEIGHTS.none } });
    scored.sort((a, b) => b.score - a.score);
    // Weighted random, not argmax: varied motion, and a decision log a later model can learn from.
    const { item: picked, p } = sample(scored, this.random);
    const candidate = picked?.c ?? null;
    const speed = candidate ? this.speedFor(candidate, ctx.slot) : 1;
    const why = picked ? explain(picked.terms) : "no candidate";
    const decision: MotionDecision = {
      id: decisionId(now),
      at: Math.round(now * 1000),
      kind,
      slot: ctx.slot,
      choice: candidate?.id ?? "none",
      speed,
      why,
      p: Math.round(p * 1000) / 1000,
      top: scored.slice(0, TOP_MAX).map(s => ({ id: s.c?.id ?? "none", score: Math.round(s.score * 100) / 100 })),
      ...(signals || ctx.cue || ctx.classifier || ctx.energy
        ? { signals: { ...(ctx.cue ? { cue: ctx.cue } : {}), ...(ctx.classifier ? { classifier: ctx.classifier } : {}), ...(ctx.energy ? { energy: Math.round(ctx.energy * 100) / 100 } : {}), ...signals } }
        : {}),
    };
    if (candidate) this.remember(candidate.id, now);
    this.onDecision?.(decision);
    return { candidate, speed, why, decision };
  }

  /** Report a choice made outside scoring (a clip the user picked), and remember it. */
  forced(id: string, slot: ClipSlot, why: string): Choice {
    const now = this.now();
    const candidate = this.byId.get(id) ?? null;
    const speed = candidate ? this.speedFor(candidate, slot) : 1;
    const decision: MotionDecision = { id: decisionId(now), at: Math.round(now * 1000), kind: "clip", slot, choice: id, speed, why, p: 1, top: [], signals: { source: "user" } };
    this.remember(id, now);
    this.onDecision?.(decision);
    return { candidate, speed, why, decision };
  }

  private remember(id: string, now: number): void {
    this.history = this.history.filter(h => now - h.at < HISTORY_MAX_AGE);
    this.history.push({ id, at: now });
    if (this.history.length > HISTORY_MAX) this.history.shift();
  }
}

function distance(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

/** Sample softmax(score / TEMPERATURE); returns the item and the probability it had. */
function sample<T extends { score: number }>(items: T[], random: () => number): { item: T | undefined; p: number } {
  if (items.length <= 1) return { item: items[0], p: 1 };
  const max = items[0].score;
  const w = items.map(i => Math.exp((i.score - max) / TEMPERATURE));
  const total = w.reduce((a, b) => a + b, 0);
  let r = random() * total;
  for (let i = 0; i < items.length; i++) {
    r -= w[i];
    if (r <= 0) return { item: items[i], p: w[i] / total };
  }
  return { item: items[items.length - 1], p: w[items.length - 1] / total };
}

/** Candidates kept per logged decision. */
const TOP_MAX = 40;

/** A short unique id: time plus random, base 36. Uses Math.random so it never shifts the injected sampler's sequence. */
function decisionId(now: number): string {
  return `${Math.round(now * 1000).toString(36)}-${Math.floor(Math.random() * 36 ** 6).toString(36).padStart(6, "0")}-${(++decisionSeq).toString(36)}`;
}
let decisionSeq = 0;

const TERM_LABEL: Record<string, string> = {
  calm: "calm", fit: "fits voice", cue: "cue", classifier: "classifier", energetic: "energy",
  repeat: "recent", prior: "prior", bias: "order", none: "nothing",
};

/** A short reason from the score terms: the biggest contributions, signed. */
function explain(terms: Record<string, number>): string {
  return Object.entries(terms)
    .filter(([, v]) => Math.abs(v) >= 0.05)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, 3)
    .map(([k, v]) => `${TERM_LABEL[k] ?? k} ${v > 0 ? "+" : ""}${v.toFixed(1)}`)
    .join(" · ") || "only choice";
}

/**
 * Movement 0..1 for a library: each clip's raw motion (mean joint turn per
 * second) relative to the library's median, so 0.5 is a typical clip.
 */
export function normalizeMovement(raw: number[]): number[] {
  const sorted = raw.filter(v => v > 0).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 1;
  return raw.map(v => (v > 0 ? v / (v + median) : 0));
}

/** Saved recent history per model, so a reload doesn't restart the rotation. */
export function loadHistory(key: string): HistoryEntry[] {
  try {
    const raw = globalThis.localStorage?.getItem(`avatar-motion-history:${key}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

export function saveHistory(key: string, history: readonly HistoryEntry[]): void {
  try { globalThis.localStorage?.setItem(`avatar-motion-history:${key}`, JSON.stringify(history)); } catch { /* storage full or blocked */ }
}
