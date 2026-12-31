"use client";

/**
 * TASK-4985: carries out a bot's `avatar_animation` tool in a window showing
 * that bot's avatar: plays the move now, or lists the moves this avatar has,
 * and says whether it started. Every such window plays it; one that shows
 * another bot stays silent. The automatic pick after a reply is separate
 * (useAvatarStore.triggerAnimation).
 */
import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import { onAppEvent } from "@/lib/appEvents";
import { answerBotRequest, isBotRequest, isFresh } from "@/lib/botRequest";
import { GESTURE_NAMES, gestureFor } from "./creature/gestureRules";
import { disabledAnimations, useAnimationCatalog, type AnimationChoice } from "./useAnimationCatalog";

interface Body {
  isVrm: boolean;
  /** Installed clip files: what FBX and GLB bodies play. */
  clips: readonly string[];
  /** Saved pose animations, VRM bodies only. */
  saved: ReadonlySet<string>;
}

/** The moves this body has: the enabled triggers that play something on it, then its built-in gestures. */
export function movesFor(body: Body, catalog: readonly AnimationChoice[], disabled: ReadonlySet<string>): AnimationChoice[] {
  const plays = (name: string) => (body.isVrm ? body.saved.has(name) || gestureFor(name) !== null : body.clips.includes(name));
  const moves = catalog.filter((row) => plays(row.name));
  if (!body.isVrm) return moves;
  const listed = new Set([...disabled, ...moves.map((m) => m.name)].map(plain));
  return [...moves, ...Object.values(GESTURE_NAMES).filter((name) => !listed.has(plain(name))).map((name) => ({ name, description: null }))];
}

const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The move called `name`, whatever its case, spaces or punctuation. */
export function findMove(moves: readonly AnimationChoice[], name: string): string | null {
  return (moves.find((m) => m.name === name) ?? moves.find((m) => plain(m.name) === plain(name)))?.name ?? null;
}

const SEEN_LIMIT = 50;

interface View extends Body {
  bot: string | null | undefined;
  /** The user is posing or adjusting the avatar, so nothing else may move it. */
  busy: boolean;
  /** The move playing now. */
  playing: string | null;
  play: (name: string) => void;
}

/** Returns what the avatar calls when a named move starts, or can't. */
export function useBotMoves(view: View): (name: string, started: boolean) => void {
  const catalog = useAnimationCatalog(true);
  const seen = useRef<string[]>([]);
  const waiting = useRef<{ request: { request_id: string; bot_id: string }; name: string } | null>(null);

  const receive = useEffectEvent((detail: unknown) => {
    if (!isBotRequest(detail) || detail.bot_id !== view.bot || seen.current.includes(detail.request_id)) return;
    seen.current = [...seen.current.slice(1 - SEEN_LIMIT), detail.request_id];
    if (!isFresh(detail, Date.now())) return;
    const answer = (body: object) => void answerBotRequest(detail, { answer: body });
    const animations = movesFor(view, catalog, disabledAnimations());
    const asked = (detail as { name?: unknown }).name;
    if (typeof asked !== "string") return answer({ animations });
    const name = findMove(animations, asked);
    if (!name) return answer({ played: false, reason: "unknown", animations });
    if (document.visibilityState === "hidden") return answer({ played: false, reason: "hidden" });
    if (view.busy) return answer({ played: false, reason: "busy" });
    if (view.playing === name) return answer({ played: true, name });
    // Answered when the avatar says it started; one still loading doesn't answer in time.
    waiting.current = { request: detail, name };
    view.play(name);
  });
  useEffect(() => onAppEvent("app:avatar-animation", (detail) => receive(detail)), []);

  return useCallback((name, started) => {
    const asked = waiting.current;
    if (asked?.name !== name) return;
    waiting.current = null;
    void answerBotRequest(asked.request, { answer: started ? { played: true, name } : { played: false, reason: "failed", name } });
  }, []);
}
