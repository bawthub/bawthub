import { useFrame, useThree } from "@react-three/fiber";
import { MathUtils } from "three";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { getPalette } from "@/lib/botColorUtils";
import { useBotColors } from "@/lib/bots/useBotColors";
import type { BotRecord } from "@/lib/useBots";
import type { Placard } from "./placardModel";
import { type Control, placeReel, REEL_TIME, type ReelPlace } from "./reelMotion";

interface Place {
  /** The placard goes between its buttons, or under those it would touch. */
  toolbar: RefObject<HTMLElement | null>;
  /** Pixels at the top that are always kept clear. */
  coveredTop: number;
  /** Pixels of the canvas behind a side panel. The canvas is moved so its middle is the middle of the rest. */
  panel: number;
}

/**
 * TASK-5074: inside the Canvas, names the bot when the avatar switches to it.
 * A 3D placard at the top of the viewer: the icon spins like a coin and the
 * letters roll in. It has nothing to do with where she stands.
 */
export default function SwitchPlacard({ bot, turn, onDone, ...place }: {
  bot: BotRecord | undefined;
  /** The switch to announce, from useSwitchTurn. */
  turn: number;
  onDone: (turn: number) => void;
} & Place) {
  const gl = useThree((s) => s.gl);
  const colors = useBotColors();
  const [ready, setReady] = useState<{ turn: number; placard: Placard } | null>(null);
  const name = bot?.name || bot?.slug, avatar = bot?.avatar, avatarRender = bot?.avatar_render;
  const color = bot ? getPalette(colors, bot.display_color ?? bot.color).hex : null;

  useEffect(() => {
    if (!name || !color) return;
    const stop = new AbortController();
    let made: Placard | null = null;
    void (async () => {
      try {
        const { makePlacard } = await import("./placardModel");
        if (stop.signal.aborted) return;
        made = await makePlacard(gl, { name, color, avatar, avatarRender }, stop.signal);
        if (made) setReady({ turn, placard: made });
      } catch (error) {
        console.warn("[avatar] the bot's placard couldn't be made:", error);
        if (!stop.signal.aborted) onDone(turn);
      }
    })();
    return () => { stop.abort(); made?.dispose(); };
  }, [gl, turn, name, color, avatar, avatarRender, onDone]);

  return ready?.turn === turn ? <Show key={turn} placard={ready.placard} turn={turn} onDone={onDone} {...place} /> : null;
}

/** The controls over the canvas that can be seen now, in canvas pixels from its top and its middle. */
function controlsOver(canvas: HTMLElement, toolbar: HTMLElement | null, width: number) {
  const area = canvas.getBoundingClientRect(), middle = area.left + area.width / 2;
  const inCanvas = (el: Element): Control => {
    const r = el.getBoundingClientRect();
    return { left: r.left - middle, right: r.right - middle, top: r.top - area.top, bottom: r.bottom - area.top };
  };
  const seen = (c: Control) => c.right > c.left && c.bottom > c.top;
  // The toolbar is see-through between its buttons. A menu open under it doesn't count.
  const bar = toolbar && inCanvas(toolbar);
  const buttons = [...(toolbar?.querySelectorAll("button, a, input") ?? [])].map(inCanvas).filter((c) => seen(c) && c.top < bar!.bottom);
  // The clip bar is solid. With a mouse it only shows while it is pointed at, and it can be dragged anywhere.
  const review = canvas.closest("[data-avatar-root]")?.querySelector("[data-clip-review]");
  const row = review && Number(getComputedStyle(review).opacity) > 0.05 ? review.querySelector("[data-clip-row]") : null;
  const clips = row && inCanvas(row);
  return {
    toolbar: buttons,
    clips: clips && seen(clips) ? clips : null,
    // The toolbar ends where the bots' bar at the side begins.
    sides: { left: Math.max(-width / 2, bar?.left ?? -Infinity), right: Math.min(width / 2, bar?.right ?? Infinity) },
  };
}

function Show({ placard, turn, onDone, toolbar, coveredTop, panel }: { placard: Placard; turn: number; onDone: (turn: number) => void } & Place) {
  const still = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  const t = useRef(0);
  const now = useRef<(ReelPlace & { shown: number }) | null>(null);
  // A frame of priority 1 does the canvas's drawing itself: her first, then the placard over her.
  useFrame(({ gl, scene, camera, size }, delta) => {
    gl.render(scene, camera);
    t.current += Math.min(delta, 0.1);
    if (t.current >= REEL_TIME) { onDone(turn); return; }
    const width = size.width - panel;
    const place = placeReel({ width, height: size.height, units: placard.units, top: coveredTop, ...controlsOver(gl.domElement, toolbar.current, width) });
    const was = now.current;
    if (!was) {
      if (place) now.current = { ...place, shown: 1 };
    } else {
      // The clip bar can come up during the show: it slides aside, or fades out where it is when there is no room.
      const to = (from: number, end: number) => MathUtils.damp(from, end, 14, delta);
      if (place && (still || was.shown < 0.01)) Object.assign(was, place);
      else if (place) Object.assign(was, { scale: to(was.scale, place.scale), x: to(was.x, place.x), y: to(was.y, place.y) });
      was.shown = to(was.shown, place ? 1 : 0);
    }
    if (now.current) placard.draw(t.current, still, { width: size.width, height: size.height, ...now.current });
  }, 1);
  return null;
}
