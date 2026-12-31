import { useFrame } from "@react-three/fiber";
import { useEffect, useId, useMemo, useRef, type CSSProperties, type RefObject } from "react";
import * as THREE from "three";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import type { BotRecord } from "@/lib/useBots";
import { findHead } from "../emotes/AvatarEmote";
import { ARCS_TIME, FADE, arcsBox, arcsPose, fadeTo, type ArcsBox } from "./arcsMotion";
import { guessHead, measureHead, type HeadSize } from "./measureHead";
import { SWITCH_ARCS_CSS } from "./switchArcsCss";

/**
 * TASK-4827: names the bot when the avatar switches to it, with two arcs of
 * light round her head. The light is page content behind the see-through
 * canvas, so she always stands in front of it, and nothing here can move her
 * or take a click.
 */
function useInk(bot: BotRecord | undefined) {
  const colors = useBotColors();
  return bot ? getPalette(colors, bot.display_color ?? bot.color) : null;
}

const BEAM = "M104 38 C-38 118 -4 312 168 348";
const WAKE = "M86 65 C-32 149 18 318 158 337";
const BOTH_SIDES = [undefined, "translate(400 0) scale(-1 1)"];

/** The arcs and their glow. Goes before the canvas, which then draws over them. */
export function SwitchLight({ bot, elRef, shift }: { bot: BotRecord | undefined; elRef: RefObject<HTMLDivElement | null>; shift: number }) {
  const ink = useInk(bot);
  const trail = useId();
  return (
    <div className="switch-arcs" aria-hidden style={{ "--ink": ink?.hex, translate: `${-shift}px` } as CSSProperties}>
      <style>{SWITCH_ARCS_CSS}</style>
      <div ref={elRef} className="switch-light">
        <div className="switch-glow" />
        {/* Its own drawing: Safari doesn't blur one path inside another. */}
        <svg className="switch-mist" viewBox="0 0 400 400" preserveAspectRatio="none">
          {BOTH_SIDES.map((side, i) => <path key={i} d={BEAM} transform={side} stroke={`url(#${trail})`} />)}
        </svg>
        <svg className="switch-lines" viewBox="0 0 400 400" preserveAspectRatio="none">
          <defs>
            <linearGradient id={trail} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="var(--ink)" stopOpacity="0" />
              <stop offset=".27" stopColor="var(--ink)" />
              <stop offset=".79" stopColor="white" />
              <stop offset="1" stopColor="var(--ink)" stopOpacity=".18" />
            </linearGradient>
          </defs>
          {BOTH_SIDES.map((side, i) => (
            <g key={i} transform={side}>
              <path d={BEAM} stroke={`url(#${trail})`} strokeWidth="2.2" />
              <path d={WAKE} stroke={`url(#${trail})`} strokeWidth="1" opacity=".55" />
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

/** The bot's icon and name, below the face. Goes after the canvas. */
export function SwitchName({ bot, turn, elRef, shift }: { bot: BotRecord | undefined; turn: number; elRef: RefObject<HTMLDivElement | null>; shift: number }) {
  const ink = useInk(bot);
  if (!bot) return null;
  return (
    <div className="switch-arcs switch-arcs-front" aria-hidden style={{ "--ink": ink?.hex, translate: `${-shift}px` } as CSSProperties}>
      {/* A new one for each switch, so a new name never shows at the last one's strength. */}
      <div key={turn} ref={elRef} className="switch-title">
        <div className="switch-name">
          <BotChip name={bot.name || bot.slug} palette={ink} avatar={bot.avatar} avatarRender={bot.avatar_render} variant="plain" size="row" uppercase={false} truncateName />
        </div>
      </div>
    </div>
  );
}

/** Her head bone turns up a moment after she does. Past this many seconds she hasn't got one. */
const HEAD_WAIT = 2;
/** A redraw of the blurred light is slow on phones, so it is only resized for a change you'd see. */
const RESIZE = 0.03;

const _v = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _back = new THREE.Vector3();

/** Inside the Canvas: keeps the light and name on her head and plays them. */
export function SwitchArcsAnchor({ turn, onDone, coveredTop, coveredBottom, lightRef, nameRef, hintRef }: {
  /** The switch to announce, from useSwitchTurn. */
  turn: number;
  onDone: (turn: number) => void;
  /** Shares of the canvas height that controls cover. */
  coveredTop: number;
  coveredBottom: number;
  lightRef: RefObject<HTMLDivElement | null>;
  nameRef: RefObject<HTMLDivElement | null>;
  /** The idle hint above the message box, which makes way for the name. */
  hintRef: RefObject<HTMLElement | null>;
}) {
  const still = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  const run = useRef({ turn: 0, t: 0, from: 0, light: 0 });
  const head = useRef<{ bone: THREE.Object3D | null; size: HeadSize } | null>(null);
  const waited = useRef(0);
  const center = useRef(new THREE.Vector3());
  /** The lowest her chin has been in this switch, in half heads below the middle, so the name doesn't bob with it. */
  const chinLow = useRef(0);
  /** How much of the name shows. Once she leaves no room for it, it stays away for this switch, so it doesn't flicker as she moves. */
  const room = useRef({ left: true, name: 1 });
  /** How far the hint has made way, once the name has touched it in this switch. */
  const hint = useRef({ touched: false, away: 0 });
  /** The size on the page now. */
  const drawn = useRef<ArcsBox | null>(null);

  // The anchor goes with the last switch, or with her model while it reloads.
  useEffect(() => {
    const light = lightRef.current;
    return () => {
      if (light) light.style.opacity = "0";
      // The hint of the moment, which can have come and gone since.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      if (hintRef.current) hintRef.current.style.opacity = "";
    };
  }, [lightRef, hintRef]);

  useFrame(({ scene, camera, size }, delta) => {
    const light = lightRef.current, name = nameRef.current;
    if (!light || !name) return;
    const dt = Math.min(delta, 0.1);
    const r = run.current;
    if (r.turn !== turn) {
      run.current = { turn, t: 0, from: r.light, light: r.light };
      head.current = null;
      drawn.current = null;
      chinLow.current = 0;
      hint.current.touched = false;
      return;
    }

    const fresh = !head.current;
    if (!head.current) {
      waited.current += dt;
      const found = findHead(scene);
      const measured = found && measureHead(found.model, found.head);
      const guess = measured || waited.current < HEAD_WAIT ? null : guessHead(scene);
      if (measured) head.current = { bone: found!.head, size: measured };
      else if (guess) head.current = { bone: null, size: guess };
      else return;
    }
    const h = head.current!;
    // A little behind her head, so its sway doesn't shake the name.
    _v.copy(h.size.center);
    if (h.bone) {
      h.bone.updateWorldMatrix(true, false);
      h.bone.localToWorld(_v);
    }
    if (fresh) center.current.copy(_v);
    else center.current.lerp(_v, 1 - Math.exp(-dt * 7));

    camera.matrixWorld.extractBasis(_right, _up, _back);
    const tan = 2 * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov / 2));
    /** World size of a pixel at `v`, which is taken from the camera. */
    const pixelAt = (v: THREE.Vector3) => (tan * Math.max(camera.near, -v.dot(_back))) / size.height;
    if (h.bone && h.size.chin.length) {
      _v.sub(camera.position);
      const headPx = pixelAt(_v), mid = -_v.dot(_up) / headPx;
      for (const point of h.size.chin) {
        h.bone.localToWorld(_v.copy(point)).sub(camera.position);
        chinLow.current = Math.max(chinLow.current, ((-_v.dot(_up) / pixelAt(_v) - mid) * headPx) / h.size.hh);
      }
    }
    _v.copy(center.current).sub(camera.position);
    const px = pixelAt(_v);
    const midY = size.height / 2 - _v.dot(_up) / px;
    const box = arcsBox(
      { x: size.width / 2 + _v.dot(_right) / px, top: midY - h.size.hh / px, bottom: midY + h.size.hh / px, chin: midY + ((h.size.chin.length ? chinLow.current : 1) * h.size.hh) / px, width: (2 * h.size.hw) / px },
      { width: size.width, height: size.height, coveredTop: coveredTop * size.height, coveredBottom: coveredBottom * size.height },
    );
    if (fresh) room.current = { left: box.nameFits, name: box.nameFits ? 1 : 0 };
    else if (!box.nameFits) room.current.left = false;
    room.current.name = fadeTo(room.current.name, room.current.left ? 1 : 0, dt);
    const was = drawn.current;
    if (!was || Math.abs(box.width / was.width - 1) > RESIZE || Math.abs(box.height / was.height - 1) > RESIZE) {
      drawn.current = box;
      light.style.width = `${box.width}px`;
      light.style.height = `${box.height}px`;
      name.style.maxWidth = `${size.width * 0.96}px`;
      name.style.setProperty("--type", `${box.type}px`);
      name.style.setProperty("--line", `${box.line}px`);
    }

    r.t += dt;
    const p = arcsPose(r.t, still, r.from);
    r.light = p.light;
    light.style.opacity = `${p.light}`;
    light.style.transform = `translate(${box.x - drawn.current!.width / 2}px, ${box.top}px) scale(${p.scaleX}, ${p.scaleY})`;
    // Whole inside the window, wherever she stands in it.
    const reach = size.width / 2 - name.offsetWidth / 2 - size.width * 0.02;
    const x = size.width / 2 + Math.max(-reach, Math.min(reach, box.x - size.width / 2));
    const named = p.name * room.current.name;
    // Where the name was drawn last, before this frame moves it.
    if (hintRef.current && named > 0) {
      const a = name.querySelector(".switch-name")!.getBoundingClientRect(), b = hintRef.current.getBoundingClientRect();
      if (a.bottom > b.top && a.top < b.bottom && a.right > b.left && a.left < b.right) hint.current.touched = true;
    }
    hint.current.away = fadeTo(hint.current.away, hint.current.touched && named > 0 && r.t < ARCS_TIME - FADE ? 1 : 0, dt);
    if (hintRef.current) hintRef.current.style.opacity = `${1 - hint.current.away}`;
    name.style.opacity = `${named}`;
    name.style.transform = `translate(${x}px, ${box.nameY}px) translate(-50%, ${(p.below - 0.5) * 100}%)`;
    if (r.t >= ARCS_TIME) onDone(turn);
  });
  return null;
}
