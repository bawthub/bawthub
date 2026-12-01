"use client";

import { useSyncExternalStore } from "react";
import type { AnimationChoice } from "../useAnimationCatalog";
import { useAvatarStore } from "../../useAvatarStore";

/**
 * TASK-533: Live2D emotes for llm-bawt's animation classifier.
 *
 * Each mounted Live2D model publishes a catalog built from its own expressions
 * and motion groups. The classifier embeds `name. description`, so only
 * entries with a recognizable meaning are offered; opaque exports (f01,
 * exp_03) are left out and a model with nothing describable has an empty
 * catalog, which sends no animations at all.
 */
export interface Live2DEmote extends AnimationChoice {
  description: string;
  kind: "expression" | "motion";
  /** Expression name or index, or motion group name. */
  target: string | number;
  /** Motion count in the group (a random one plays). */
  count?: number;
}

const EXPRESSION_MEANINGS: [RegExp, string, string][] = [
  [/angry|anger|mad/i, "angry", "angry, annoyed, irritated or frustrated; scolding or complaining"],
  [/blush/i, "blushing", "embarrassed, flustered, shy or bashful; blushing at a compliment"],
  [/sad|cry|tear/i, "sad", "sad, sorry, disappointed or hurt; sympathizing with bad news"],
  [/smile|happy|joy|laugh/i, "smile", "happy, pleased, cheerful or amused; smiling and friendly"],
  [/surpris|shock|wow|amaze/i, "surprised", "surprised, shocked or amazed; reacting to something unexpected"],
  [/heart|love/i, "love", "affectionate, loving, adoring or delighted; warm feelings"],
  [/dark|menac|evil/i, "dark look", "menacing, sinister, ominous or deadpan threatening"],
  [/fear|scare|nervous|anxi/i, "nervous", "nervous, scared, worried or anxious; uneasy about something"],
  [/disgust|gross/i, "disgusted", "disgusted, grossed out or repulsed; something unpleasant"],
  [/smirk|smug/i, "smirk", "smug, teasing, sly or sarcastic; a knowing smirk"],
  [/sleep|tired|yawn/i, "sleepy", "sleepy, tired, drowsy or bored; winding down for the night"],
];

const GESTURE_DESCRIPTION =
  "an animated, upbeat body gesture: excited, enthusiastic, playful or celebrating";

interface ModelDefinitions {
  motions?: Record<string, unknown[] | undefined>;
  expressions?: { Name?: string; name?: string }[];
}

/**
 * Pure: the describable emotes of one model. The viewer config's emotionMap
 * (emotion word → expression index) wins; named expressions fill the rest.
 */
export function buildLive2DEmotes(
  defs: ModelDefinitions,
  idleGroup = "Idle",
  emotionMap: Record<string, number> = {},
): Live2DEmote[] {
  const out: Live2DEmote[] = [];
  const used = new Set<string>();
  const expressionCount = defs.expressions?.length ?? 0;
  for (const [emotion, index] of Object.entries(emotionMap)) {
    if (!Number.isInteger(index) || index < 0 || index >= expressionCount) continue;
    const meaning = EXPRESSION_MEANINGS.find(([re]) => re.test(emotion));
    if (!meaning || used.has(meaning[1])) continue;
    used.add(meaning[1]);
    out.push({ name: meaning[1], description: meaning[2], kind: "expression", target: index });
  }
  for (const exp of defs.expressions ?? []) {
    const id = exp.Name ?? exp.name;
    if (!id) continue;
    const meaning = EXPRESSION_MEANINGS.find(([re]) => re.test(id));
    if (!meaning || used.has(meaning[1])) continue;
    used.add(meaning[1]);
    out.push({ name: meaning[1], description: meaning[2], kind: "expression", target: id });
  }
  for (const [group, list] of Object.entries(defs.motions ?? {})) {
    if (!group || group.toLowerCase() === idleGroup.toLowerCase() || !list?.length) continue;
    // One entry per model: every non-idle group gets the same generic meaning,
    // so offering several would only split the classifier's vote.
    if (out.some((e) => e.kind === "motion")) break;
    out.push({ name: "gesture", description: GESTURE_DESCRIPTION, kind: "motion", target: group, count: list.length });
  }
  return out;
}

// ─── Registry of mounted models ──────────────────────────────────────────────

const EMPTY: AnimationChoice[] = [];
const registry = new Map<symbol, Live2DEmote[]>();
let mounted = 0;
let snapshot: { present: boolean; catalog: AnimationChoice[] } = { present: false, catalog: EMPTY };
const listeners = new Set<() => void>();

function publish() {
  const byName = new Map<string, AnimationChoice>();
  for (const list of registry.values()) {
    for (const e of list) if (!byName.has(e.name)) byName.set(e.name, { name: e.name, description: e.description });
  }
  snapshot = { present: mounted > 0, catalog: byName.size ? [...byName.values()] : EMPTY };
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};
const getSnapshot = () => snapshot;
const serverSnapshot = { present: false, catalog: EMPTY };

/** Whether a Live2D avatar is on screen, and the merged catalog of its emotes. */
export function useLive2DEmoteCatalog(): { present: boolean; catalog: AnimationChoice[] } {
  return useSyncExternalStore(subscribe, getSnapshot, () => serverSnapshot);
}

/** Model surface the player needs (pixi-live2d-display Live2DModel). */
export interface EmoteModel {
  expression: (id?: number | string) => unknown;
  motion: (group: string, index?: number, priority?: number) => unknown;
  internalModel: unknown;
}

const FORCE_PRIORITY = 3;
export const EXPRESSION_HOLD_MS = 4500;

function definitionsOf(model: EmoteModel): ModelDefinitions {
  const mm = (model.internalModel as {
    motionManager?: {
      definitions?: Record<string, unknown[] | undefined>;
      expressionManager?: { definitions?: { Name?: string; name?: string }[] };
    };
  }).motionManager;
  return { motions: mm?.definitions, expressions: mm?.expressionManager?.definitions };
}

/**
 * Back to neutral. pixi-live2d-display's resetExpression() applies the default
 * expression but keeps `currentExpression`, and setExpression() refuses the
 * current index, so the same pick would never replay; point it at the default
 * too.
 */
function resetExpression(model: EmoteModel) {
  const em = (model.internalModel as {
    motionManager?: {
      expressionManager?: { resetExpression?: () => void; currentExpression?: unknown; defaultExpression?: unknown };
    };
  }).motionManager?.expressionManager;
  if (!em?.resetExpression) return;
  em.resetExpression();
  if (em.defaultExpression !== undefined) em.currentExpression = em.defaultExpression;
}

/**
 * Publish the model's emotes and play the classifier's pick when it names one
 * of them. A motion plays once at force priority and the model's idle group
 * resumes on its own; an expression holds briefly, then resets to neutral.
 * Lip-sync and the speaking nod write parameters after motions, so they keep
 * running on top. Returns the detach function.
 */
export function attachLive2DEmotes(
  model: EmoteModel,
  idleGroup = "Idle",
  emotionMap?: Record<string, number>,
): () => void {
  const token = Symbol("live2d-emotes");
  let emotes: Live2DEmote[] = [];
  try { emotes = buildLive2DEmotes(definitionsOf(model), idleGroup, emotionMap); } catch { emotes = []; }
  registry.set(token, emotes);
  mounted += 1;
  publish();

  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  const play = (name: string | null) => {
    const emote = name ? emotes.find((e) => e.name === name) : undefined;
    if (!emote) return;
    try {
      if (emote.kind === "expression") {
        model.expression(emote.target);
        if (resetTimer) clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
          resetTimer = null;
          try { resetExpression(model); } catch { /* model gone */ }
        }, EXPRESSION_HOLD_MS);
      } else {
        const index = Math.floor(Math.random() * (emote.count ?? 1));
        model.motion(String(emote.target), index, FORCE_PRIORITY);
      }
    } catch { /* model mid-teardown */ }
    // Consumed: a repeat of the same pick must fire again. Deferred so every
    // mounted model (voice stage and PIP) sees the pick first — Zustand hands
    // later listeners the live state, which a synchronous clear would erase.
    queueMicrotask(() => {
      const store = useAvatarStore.getState();
      if (store.pendingAnimation === emote.name) store.clearPendingAnimation();
    });
  };
  // Only picks made while mounted: a stale pick must not replay on remount.
  const unsubscribe = useAvatarStore.subscribe((state, prev) => {
    if (state.pendingAnimation !== prev.pendingAnimation) play(state.pendingAnimation);
  });

  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    unsubscribe();
    if (resetTimer) clearTimeout(resetTimer);
    registry.delete(token);
    mounted -= 1;
    publish();
  };
}
