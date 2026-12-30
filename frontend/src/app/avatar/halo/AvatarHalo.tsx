import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, type RefObject } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import type { BotRecord } from "@/lib/useBots";
import { desktopMask } from "@/lib/desktopMode";
import { findHead } from "../emotes/AvatarEmote";
import { lookUp } from "../glance";
import { buildHalo, disposeHalo, fadeHalo, haloPalette, type HaloBody, type HaloBot, type HaloFit } from "./haloModel";
import { EDGE, HaloClock, aboveHead, arrowLow, bandTop, clearOfBar, haloPose, makeRoom, overEyes, underControls, type Bar } from "./haloMotion";
import { guessHead, measureHead, type HeadSize } from "./measureHead";

/** The halo's own lights and reflections, so it looks the same whatever the
 *  avatar's lighting is set to. */
function haloScene(gl: THREE.WebGLRenderer) {
  const scene = new THREE.Scene();
  const lights = new THREE.Group();
  lights.add(new THREE.AmbientLight("#fff", 0.35));
  for (const [color, intensity, at] of [["#fff", 1.5, [2, 5, 3]], ["#a0c4ff", 0.3, [-2, 4, -1]], ["#fff6ec", 0.8, [0, 2.4, 5]]] as const) {
    const l = new THREE.DirectionalLight(color, intensity);
    l.position.set(at[0], at[1], at[2]);
    lights.add(l, l.target);
  }
  const root = new THREE.Group();
  scene.add(lights, root);
  const pmrem = new THREE.PMREMGenerator(gl);
  const room = new RoomEnvironment();
  const reflections = pmrem.fromScene(room, 0.04);
  room.dispose();
  pmrem.dispose();
  scene.environment = reflections.texture;
  scene.environmentIntensity = 0.55;
  return { scene, lights, root, reflections };
}

/** Draw the halo round what's already on the canvas. */
function drawRound(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, planes: { near: THREE.Plane[]; far: THREE.Plane[] }) {
  const autoClear = gl.autoClear;
  gl.autoClear = false;
  // The far half, hidden where she is in front of it; then the near half over everything.
  gl.clippingPlanes = planes.far;
  gl.render(scene, camera);
  gl.clearDepth();
  gl.clippingPlanes = planes.near;
  gl.render(scene, camera);
  gl.clippingPlanes = [];
  gl.autoClear = autoClear;
}

/** The bot bar down the page's edge, pixels. */
const BOT_BAR = 42;

/** The idle-clip bar while it's showing over the canvas, for a picture moved `down`; it comes and goes with the mouse. */
function floatingBar(canvas: HTMLCanvasElement, down: number): Bar | null {
  const row = document.querySelector("[data-clip-row]");
  if (!row || getComputedStyle(row.closest("[data-clip-review]") ?? row).opacity === "0") return null;
  const b = row.getBoundingClientRect(), c = canvas.getBoundingClientRect();
  const midX = c.left + c.width / 2, midY = c.top + c.height / 2;
  return { left: b.left - midX, right: b.right - midX, top: midY - b.top + down, bottom: midY - b.bottom + down };
}

/** Her head bone turns up a moment after she does. Past this many seconds she hasn't got one. */
const HEAD_WAIT = 2;

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

/**
 * TASK-4110: names the bot you're hearing when the avatar switches. While
 * mounted it does the drawing, since the halo goes round her head: its far
 * half behind her, its near half over ears, hats and hair so they never cover
 * the name.
 */
export default function AvatarHalo({ bot, turn, onDone, coveredTop, lightRef, emoteRef }: {
  bot: BotRecord | undefined;
  /** The switch to announce, from useHaloTurn; 0 for none. */
  turn: number;
  /** That switch's halo has come and gone. */
  onDone: (turn: number) => void;
  /** Share of the canvas height that controls cover at the top; the band stays below them. */
  coveredTop: number;
  /** A light in her scene for the halo to shine on her with. */
  lightRef: RefObject<THREE.DirectionalLight | null>;
  /** The thinking mark, which sits where the halo goes. */
  emoteRef: RefObject<HTMLElement | null>;
}) {
  const gl = useThree((s) => s.gl);
  const view = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const colors = useBotColors();
  const clock = useMemo(() => new HaloClock<HaloBot>(), []);
  const stage = useRef<ReturnType<typeof haloScene> | null>(null);
  const body = useRef<HaloBody | null>(null);
  const shown = useRef<HaloBot | null>(null);
  const accent = useRef(new THREE.Color());
  /** The head's size in halo units when the band was built. */
  const builtFor = useRef(0);
  const head = useRef<{ bone: THREE.Object3D | null; size: HeadSize } | null>(null);
  const center = useRef(new THREE.Vector3());
  /** The canvas the band's place was worked out for. */
  const placedIn = useRef({ width: 0, height: 0 });
  /** Pixels the picture is moved down by to make room for the band: wanted, and so far. */
  const down = useRef({ want: 0, now: 0 });
  const time = useRef(0);
  const planes = useMemo(() => ({ near: [new THREE.Plane()], far: [new THREE.Plane()] }), []);

  useEffect(() => {
    const made = stage.current = haloScene(gl);
    const mark = emoteRef.current, light = lightRef.current;
    return () => {
      if (body.current) disposeHalo(body.current.group);
      body.current = null;
      made.reflections.dispose();
      stage.current = null;
      desktopMask.held = false;
      lookUp.pitch = 0;
      view.clearViewOffset();
      if (light) light.intensity = 0;
      if (mark) mark.style.visibility = "";
    };
  }, [gl, view, emoteRef, lightRef]);

  const record: HaloBot | null = bot
    ? { name: bot.name || bot.slug, color: getPalette(colors, bot.display_color ?? bot.color).hex, avatar: bot.avatar, avatarRender: bot.avatar_render }
    : null;
  const latest = useRef(record);
  useEffect(() => { latest.current = record; });
  /** The switch being shown, 0 once it's over. */
  const showing = useRef(0);
  useEffect(() => {
    if (!turn || !latest.current) return;
    clock.show(latest.current, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    showing.current = turn;
    head.current = null;
  }, [turn, clock]);

  const build = (what: HaloBot, fit: HaloFit) => {
    const old = body.current;
    const made = body.current = buildHalo(what, fit);
    stage.current!.root.add(made.group);
    // Old one last: its shaders stay loaded for the new one.
    if (old) disposeHalo(old.group);
    // A new band is already where the old one had moved to.
    made.moved = clock.kind === "in" || old?.aside ? 1 : 0;
    shown.current = what;
    builtFor.current = fit.head;
    accent.current.copy(haloPalette(what.color).accent);
  };

  useFrame(({ scene, camera, size }, delta) => {
    const cam = camera as THREE.PerspectiveCamera;
    const s = stage.current;
    const dt = Math.min(delta, 0.1);
    time.current += dt;
    const idle = clock.kind === "off";
    const room = down.current;
    if (idle) room.want = 0;
    if (room.want || room.now) {
      room.now += (room.want - room.now) * (1 - Math.exp(-dt * 8));
      if (!room.want && room.now < 0.5) room.now = 0;
      if (room.now) cam.setViewOffset(size.width, size.height, 0, -room.now, size.width, size.height);
      else cam.clearViewOffset();
    }
    if (idle && showing.current && !room.now) {
      onDone(showing.current);
      showing.current = 0;
    }
    // Kept mounted with nothing to show (the desktop window), one unseen frame
    // loads the halo's shaders, so the first switch doesn't stutter.
    const warm = !!s && idle && !body.current && !!latest.current;

    let on = false;
    if (s && (!idle || warm)) {
      const fresh = !head.current;
      if (!head.current) {
        const found = findHead(scene);
        const measured = found && measureHead(found.model, found.head);
        const guess = measured || time.current < HEAD_WAIT ? null : guessHead(scene);
        if (measured) head.current = { bone: found!.head, size: measured };
        else if (guess) head.current = { bone: null, size: guess };
      }
      const h = head.current;
      if (h) {
        // Follow her head a little behind, so her sway doesn't shake the name.
        _v.copy(h.size.center);
        if (h.bone) {
          h.bone.updateWorldMatrix(true, false);
          h.bone.localToWorld(_v);
        }
        if (fresh) center.current.copy(_v);
        else center.current.lerp(_v, 1 - Math.exp(-dt * 7));

        const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
        const toward = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2);
        const rel = _v.copy(center.current).sub(cam.position);
        const depth = -rel.dot(toward);
        /** World size of a pixel at her head. */
        const px = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * depth) / size.height;
        /** The halo's size for this window: it grows with her, so it looks the
         *  same at any size, but never too small to read. */
        const unit = Math.max(0.72, Math.min(size.width / 420, size.height / 630));
        const grown = Math.max(1, unit);
        const fit: HaloFit = { head: Math.max(h.size.hw, h.size.hd) / px / unit, half: (size.width / 2 - 10) / unit };

        if (depth > cam.near) {
          if (warm) build(latest.current!, fit);
          const next = clock.tick(dt);
          if (next) build(next, fit);
          // Zoomed or resized while it's up: build it again at the new size.
          else if (clock.kind === "hold" && Math.abs(fit.head / builtFor.current - 1) > 0.12) build(shown.current!, fit);
          on = warm || clock.kind !== "off";
        } else {
          clock.tick(dt);
        }

        const b = body.current;
        if (on && b) {
          const hh = h.size.hh / px;
          const headX = rel.dot(right) / px, headY = rel.dot(up) / px;
          // Clear above her hair, but always whole inside the window and below its controls.
          const focal = depth / px;
          const across = Math.max(0, size.width / 2 - 10 - b.r * unit * 1.2);
          let x = Math.max(-across, Math.min(across, headX));
          // Its wider way across, whichever way she's facing.
          const seen = { x: headX, y: headY, hw: Math.max(h.size.hw, h.size.hd) / px, hh, hd: h.size.hd / px };
          const above = aboveHead(arrowLow(b.tip), b.r, unit, focal, seen);
          const edge = size.height * (0.5 - coveredTop) - EDGE * unit;
          if (!warm) room.want = makeRoom(above, edge, b.r, unit, focal, size.height, seen);
          // Heights here are in the picture, which moves down from the window's edge.
          const limit = edge + room.want;
          let y = Math.min(above, bandTop(limit, b.r, unit, focal));
          let ceiling = limit;
          // In a window of another size, both choices below are made afresh.
          if (placedIn.current.width !== size.width || placedIn.current.height !== size.height) {
            placedIn.current = { width: size.width, height: size.height };
            b.aside = null;
            b.tucked = false;
            b.arrow.scale.setScalar(1);
          }
          if (coveredTop > 0) {
            // Once it has made way for the bar it stays there, whatever the mouse does.
            const bar = b.aside || warm ? null : floatingBar(gl.domElement, room.want);
            if (bar) b.aside = clearOfBar(bar, x, y, b.wide, size.width / 2 - BOT_BAR, b.r, unit, focal, seen);
            if (b.aside) {
              b.moved = Math.min(1, b.moved + dt * 4);
              if (b.aside.x !== undefined) x = THREE.MathUtils.lerp(x, b.aside.x, b.moved);
              if (b.aside.limit !== undefined) {
                ceiling = THREE.MathUtils.lerp(limit, b.aside.limit, b.moved);
                y = Math.min(y, bandTop(ceiling, b.r, unit, focal));
              }
            } else if (clock.kind !== "in") b.moved = 0;
          }
          const pose = haloPose(clock, time.current);
          const p = coveredTop > 0 ? underControls(pose, y, grown, ceiling, b.r, unit, focal) : pose;
          // Pushed down over a small head, the arrow would hide her face, and
          // beside her it points at nothing. Once away it stays away, so her
          // sway can't make it flicker.
          if (coveredTop > 0 && (overEyes(y, arrowLow(b.tip), b.r, unit, focal, seen) || b.aside?.x !== undefined)) b.tucked = true;
          if (b.tucked) b.arrow.scale.setScalar(Math.max(0, b.arrow.scale.x - dt * 6));
          b.arrow.visible = b.arrow.scale.x > 0;
          s.root.position.copy(center.current).addScaledVector(right, (x - headX) * px).addScaledVector(up, (y - headY + p.up * grown) * px);
          s.root.quaternion.copy(cam.quaternion).multiply(_q.setFromEuler(_e.set(p.tilt, p.spin, 0, "XYZ")));
          s.root.scale.setScalar(px * unit * p.scale);
          s.lights.quaternion.copy(cam.quaternion);
          b.arrow.position.y = b.arrowY - p.dip;
          fadeHalo(b.group, warm ? 0 : p.alpha);

          // Up at the halo, however close up she is.
          lookUp.pitch = p.gaze * 0.4 * Math.max(0.5, Math.min(1, (y - headY) / 150 / grown));
          const light = lightRef.current;
          if (light) {
            light.intensity = p.light * 2.2;
            light.color.copy(accent.current);
            light.position.copy(center.current).addScaledVector(up, Math.max(20, y - headY) * px).addScaledVector(toward, 0.1);
            light.target.position.copy(center.current);
            light.target.updateMatrixWorld();
          }
          planes.near[0].setFromNormalAndCoplanarPoint(toward, s.root.position);
          planes.far[0].copy(planes.near[0]).negate();
        }
      }
    }
    if (!on) {
      lookUp.pitch = 0;
      if (lightRef.current) lightRef.current.intensity = 0;
    }
    desktopMask.held = on;
    if (emoteRef.current) emoteRef.current.style.visibility = on && !warm ? "hidden" : "";

    gl.render(scene, camera);
    if (!on || !s) return;
    desktopMask.read(performance.now());
    drawRound(gl, s.scene, camera, planes);
  }, 1);
  return null;
}
