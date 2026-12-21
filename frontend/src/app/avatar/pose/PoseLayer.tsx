/**
 * TASK-3511: the in-scene half of pose mode: the stick figure (a copy of her
 * normalized rig that mirrors every joint each frame) with its joint dots and
 * the rings or Move arrows for the selected joint. Posing happens on the stick
 * figure only, so she shows the pose clean. Desktop shows her and the stick
 * figure side by side; a phone shows one at a time.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { TransformControls } from "@react-three/drei";
import { POSE_LINKS, type PoseBone } from "@/lib/avatarPoseAnimation";
import type { PoseDriver } from "./poseDriver";
import { bodyAxes, IK_CHAINS, isMovable, moveChain, movesHips, solveChain, solveTwoBone } from "./poseIk";
import { styleRotateRings } from "./poseRings";

export type PoseView = "both" | "model" | "stick";

export interface PoseFraming { pos: [number, number, number]; tgt: [number, number, number] }

const DOT = new THREE.SphereGeometry(1, 12, 8);
const BONE = new THREE.CylinderGeometry(1, 1, 1, 8, 1);
BONE.translate(0, 0.5, 0);
const DOT_COLOR = new THREE.Color("#ffffff");
const SEL_COLOR = new THREE.Color("#f0abfc");
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _target = new THREE.Vector3();
const FEET: PoseBone[] = ["leftFoot", "rightFoot"];

/** A gizmo or Shift drag starting and ending, so spacing re-fits only between drags. */
interface DragEvents { start: () => void; end: () => void }

/** Each joint's nearest posable ancestor, for drawing the stick figure when a
 *  model lacks an optional bone (upper chest, toes, shoulders). */
function linksFor(has: (b: PoseBone) => boolean): [PoseBone, PoseBone][] {
  const parent = new Map<PoseBone, PoseBone>(POSE_LINKS.map(([p, c]) => [c, p]));
  const out: [PoseBone, PoseBone][] = [];
  for (const [, child] of POSE_LINKS) {
    if (!has(child)) continue;
    let p = parent.get(child);
    while (p && !has(p)) p = parent.get(p);
    if (p) out.push([p, child]);
  }
  return out;
}

/** Hide the model's body; returns the undo. */
function hideBody(scene: THREE.Object3D): () => void {
  scene.visible = false;
  return () => { scene.visible = true; };
}

interface Figure {
  root: THREE.Object3D;
  nodes: Map<PoseBone, THREE.Object3D>;
}

/** A plain copy of the normalized rig: same hierarchy and rest offsets, no meshes. */
function cloneRig(driver: PoseDriver): Figure | null {
  const vrm = driver.model;
  if (!vrm) return null;
  const src = vrm.humanoid.normalizedHumanBonesRoot;
  const root = src.clone(true);
  const byOriginal = new Map<THREE.Object3D, THREE.Object3D>();
  const a: THREE.Object3D[] = [], b: THREE.Object3D[] = [];
  src.traverse((o) => a.push(o));
  root.traverse((o) => b.push(o));
  a.forEach((o, i) => byOriginal.set(o, b[i]));
  const nodes = new Map<PoseBone, THREE.Object3D>();
  for (const [bone, node] of driver.joints()) {
    const copy = byOriginal.get(node);
    if (copy) nodes.set(bone, copy);
  }
  return { root, nodes };
}

function Dots({ nodes, selected, onSelect, onShiftDrag, size }: {
  nodes: ReadonlyMap<PoseBone, THREE.Object3D>;
  selected: PoseBone | null;
  onSelect: (bone: PoseBone) => void;
  /** Shift-press on a dot: start moving that joint (returns whether it did). */
  onShiftDrag?: (bone: PoseBone, e: { shiftKey: boolean; pointerId: number }) => boolean;
  size: number;
}) {
  const refs = useRef(new Map<PoseBone, THREE.Mesh>());
  useFrame(() => {
    for (const [bone, mesh] of refs.current) {
      const node = nodes.get(bone);
      if (node) node.getWorldPosition(mesh.position);
    }
  });
  return (
    <>
      {[...nodes.keys()].map((bone) => (
        <mesh
          key={bone}
          ref={(m) => { if (m) refs.current.set(bone, m); else refs.current.delete(bone); }}
          geometry={DOT}
          scale={bone === selected ? size * 1.4 : size}
          renderOrder={1000}
          onPointerDown={(e) => { e.stopPropagation(); onSelect(bone); onShiftDrag?.(bone, e); }}
          userData={{ poseJoint: bone }}
        >
          <meshBasicMaterial color={bone === selected ? SEL_COLOR : DOT_COLOR} depthTest={false} transparent opacity={0.9} />
        </mesh>
      ))}
    </>
  );
}

function StickFigure({ figure, links, size }: { figure: Figure; links: [PoseBone, PoseBone][]; size: number }) {
  const bones = useRef<(THREE.Mesh | null)[]>([]);
  const head = useRef<THREE.Mesh>(null);
  useFrame(() => {
    figure.root.updateMatrixWorld(true);
    links.forEach(([p, c], i) => {
      const mesh = bones.current[i];
      const a = figure.nodes.get(p), b = figure.nodes.get(c);
      if (!mesh || !a || !b) return;
      a.getWorldPosition(_a);
      b.getWorldPosition(_b);
      const len = _a.distanceTo(_b);
      mesh.position.copy(_a);
      mesh.scale.set(size * 0.55, Math.max(len, 1e-4), size * 0.55);
      mesh.quaternion.setFromUnitVectors(_up, _b.sub(_a).normalize());
    });
    const h = figure.nodes.get("head");
    if (h && head.current) {
      h.getWorldPosition(head.current.position);
      head.current.position.y += size * 4;
    }
  });
  return (
    <>
      {links.map(([p, c], i) => (
        <mesh key={`${p}-${c}`} ref={(m) => { bones.current[i] = m; }} geometry={BONE}>
          <meshStandardMaterial color="#94a3b8" roughness={0.6} />
        </mesh>
      ))}
      <mesh ref={head} geometry={DOT} scale={size * 5}>
        <meshStandardMaterial color="#94a3b8" roughness={0.6} transparent opacity={0.85} />
      </mesh>
    </>
  );
}

/**
 * Begin moving `bone` (on her real joints); returns the step that carries it
 * to a world point. A wrist or ankle reaches there with two-bone IK (elbow or
 * knee follows). The hips, spine and hip joints move her body by the drag and
 * the legs re-reach so the feet stay where they were. Any other joint turns
 * the bones above it (moveChain); a knee then re-reaches its foot to where
 * it stood.
 */
function startMove(driver: PoseDriver, bone: PoseBone): (target: THREE.Vector3) => void {
  const joints = driver.joints();
  const node = joints.get(bone);
  const hipsNode = joints.get("hips");
  const hipsQ = () => (hipsNode ? hipsNode.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion());
  const kneeHint = () => new THREE.Vector3(1, 0, 0).applyQuaternion(hipsQ());
  const planted = new Map<PoseBone, THREE.Vector3>();
  const plantFeet = (feet: PoseBone[]) => {
    for (const foot of feet) {
      const n = joints.get(foot);
      if (n) planted.set(foot, n.getWorldPosition(new THREE.Vector3()));
    }
  };
  const replant = () => {
    for (const [foot, at] of planted) {
      const chain = IK_CHAINS[foot];
      const upper = chain && joints.get(chain[0]), lower = chain && joints.get(chain[1]), end = joints.get(foot);
      if (upper && lower && end) solveTwoBone(upper, lower, end, at, kneeHint());
    }
  };
  if (!node) return () => {};
  if (movesHips(bone)) {
    plantFeet(FEET);
    const hipsAt = hipsNode ? hipsNode.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
    const from = node.getWorldPosition(new THREE.Vector3());
    return (target) => {
      driver.setHipsWorld(hipsAt.clone().add(target).sub(from));
      replant();
    };
  }
  const two = IK_CHAINS[bone];
  if (two) {
    const upper = joints.get(two[0]), lower = joints.get(two[1]);
    // A straight limb bends like a knee (about her left-right axis) or an elbow (about her up axis).
    const hint = () => (bone.endsWith("Foot") ? kneeHint() : new THREE.Vector3(0, 1, 0).applyQuaternion(hipsQ()));
    return (target) => { if (upper && lower) solveTwoBone(upper, lower, node, target, hint()); };
  }
  const chain = moveChain(bone, (b) => joints.has(b)).map((b) => joints.get(b)!);
  if (bone === "leftLowerLeg") plantFeet(["leftFoot"]);
  if (bone === "rightLowerLeg") plantFeet(["rightFoot"]);
  return (target) => { solveChain(chain, node, target); replant(); };
}

/**
 * Shift-drag on any stick-figure joint moves it to the spot under the
 * pointer (in the plane facing the camera through the joint). `offset` is
 * where the stick figure stands relative to her; the solve runs on her.
 */
function useShiftDrag(driver: PoseDriver, figure: Figure | null, offset: THREE.Vector3, drag: DragEvents) {
  const get = useThree((s) => s.get);
  // From a Shift press until the next plain click on a joint: the rings stay
  // away through the move and after it, until the person asks to rotate.
  const [active, setActive] = useState(false);
  const begin = (bone: PoseBone, e: { shiftKey: boolean; pointerId: number }) => {
    const shown = figure?.nodes.get(bone);
    if (!e.shiftKey) setActive(false);
    if (!e.shiftKey || !shown) return false;
    const { camera, gl, controls } = get();
    const orbit = controls as { enabled?: boolean } | null;
    const wasEnabled = orbit?.enabled;
    if (orbit) orbit.enabled = false;
    drag.start();
    const step = startMove(driver, bone);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      camera.getWorldDirection(new THREE.Vector3()), shown.getWorldPosition(new THREE.Vector3()));
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3();
    const el = gl.domElement;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const r = el.getBoundingClientRect();
      ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      if (ray.ray.intersectPlane(plane, hit)) step(hit.sub(offset));
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (orbit && wasEnabled !== undefined) orbit.enabled = wasEnabled;
      drag.end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    setActive(true);
    return true;
  };
  return { begin, active, hide: () => setActive(true) };
}

/** Which body axis each key nudges along, and which way. */
const NUDGE: Record<string, ["left" | "up", 1 | -1]> = {
  ArrowLeft: ["left", 1],
  ArrowRight: ["left", -1],
  ArrowUp: ["up", 1],
  ArrowDown: ["up", -1],
};
const NUDGE_FWD: Record<string, ["forward", 1 | -1]> = {
  ArrowUp: ["forward", 1],
  ArrowDown: ["forward", -1],
};

/**
 * Shift+arrows nudge the selected joint in HER body frame, whatever the
 * camera angle: Left/Right toward her left/right, Up/Down up/down, and with
 * Ctrl too, Up/Down forward/back. A small fixed step per press (holding the
 * keys repeats), with the same chain rules as a Shift-drag (startMove).
 */
function useArrowNudge(driver: PoseDriver, selected: PoseBone | null, step: number, drag: DragEvents, onMove: () => void) {
  const onMoveRef = useRef(onMove);
  useEffect(() => { onMoveRef.current = onMove; });
  useEffect(() => {
    if (!selected || !driver.editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.altKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const nudge = (e.ctrlKey ? NUDGE_FWD : NUDGE)[e.key];
      const joints = driver.joints();
      const node = joints.get(selected);
      const root = driver.model?.humanoid.normalizedHumanBonesRoot;
      if (!nudge || !node || !root) return;
      e.preventDefault();
      const [axis, sign] = nudge;
      const dir = bodyAxes(joints, root)[axis];
      const target = node.getWorldPosition(new THREE.Vector3()).addScaledVector(dir, step * sign);
      onMoveRef.current();
      drag.start();
      startMove(driver, selected)(target);
      drag.end();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [driver, selected, step, drag]);
}

/**
 * Whether Shift is down. Read from the key itself and from every pointer
 * event's shiftKey, so a Shift released outside the page doesn't stick.
 */
function useShiftHeld(enabled: boolean): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Shift") setHeld(e.type === "keydown"); };
    const pointer = (e: PointerEvent) => setHeld(e.shiftKey);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("pointermove", pointer);
    window.addEventListener("pointerdown", pointer);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("pointermove", pointer);
      window.removeEventListener("pointerdown", pointer);
    };
  }, [enabled]);
  return enabled && held;
}

/**
 * The Move gizmo for any joint: a handle that sits on the joint; dragging
 * its arrows carries the joint there (startMove). `offset` is where this
 * figure stands relative to her (the stick figure stands beside her); the
 * solve always runs on her real joints.
 */
function MoveHandle({ driver, bone, shown, offset, size, drag }: {
  driver: PoseDriver;
  drag: DragEvents;
  bone: PoseBone;
  /** The joint on the figure this handle sits on. */
  shown: THREE.Object3D;
  offset: THREE.Vector3;
  size: number;
}) {
  const handle = useRef<THREE.Group>(null);
  const dragging = useRef(false);
  const step = useRef<((target: THREE.Vector3) => void) | null>(null);
  const [handleObj, setHandleObj] = useState<THREE.Group | null>(null);
  // Sit on the joint whenever the person isn't dragging it.
  useFrame(() => {
    const h = handle.current;
    if (!h || dragging.current) return;
    shown.getWorldPosition(h.position);
    h.parent?.worldToLocal(h.position);
  });
  const begin = () => {
    dragging.current = true;
    drag.start();
    step.current = startMove(driver, bone);
  };
  const reach = () => {
    const h = handle.current;
    if (!h || !dragging.current || !step.current) return;
    step.current(h.getWorldPosition(_target).sub(offset));
  };
  return (
    <>
      <group ref={(g) => { handle.current = g; setHandleObj(g); }} />
      {handleObj && (
        <TransformControls
          object={handleObj}
          mode="translate"
          size={size}
          onMouseDown={begin}
          onMouseUp={() => { dragging.current = false; drag.end(); }}
          onObjectChange={reach}
        />
      )}
    </>
  );
}

/** The rotate rings for a joint, restyled to read clearly (poseRings). */
function RotateRings({ driver, object, size, onChange, drag }: {
  driver: PoseDriver;
  drag: DragEvents;
  object: THREE.Object3D;
  size: number;
  onChange?: () => void;
}) {
  const [controls, setControls] = useState<unknown>(null);
  useEffect(() => (controls ? styleRotateRings(controls, (a) => driver.setRingAxis(a)) : undefined), [controls, driver]);
  return (
    <TransformControls
      ref={setControls as never}
      object={object}
      mode="rotate"
      space="local"
      size={size}
      onMouseDown={drag.start}
      onMouseUp={drag.end}
      onObjectChange={onChange}
    />
  );
}

/** How far her arms stick out sideways from where her hips stood (arms down
 *  sits close, arms out sits clear), plus fingers past the wrist. */
function armReach(joints: ReadonlyMap<PoseBone, THREE.Object3D>, hips: THREE.Vector3, height: number): number {
  let reach = height * 0.16;
  for (const b of ["leftUpperArm", "leftLowerArm", "leftHand", "rightUpperArm", "rightLowerArm", "rightHand"] as const) {
    const p = joints.get(b)?.getWorldPosition(new THREE.Vector3());
    if (p) reach = Math.max(reach, Math.hypot(p.x - hips.x, p.z - hips.z) + (b.endsWith("Hand") ? height * 0.07 : 0));
  }
  return reach;
}

export default function PoseLayer({ driver, selected, onSelect, view, onFraming, coveredPx = 0 }: {
  driver: PoseDriver;
  selected: PoseBone | null;
  onSelect: (bone: PoseBone) => void;
  view: PoseView;
  /** Where the camera should sit to see both figures (desktop view only). */
  onFraming?: (framing: PoseFraming | null) => void;
  /** Canvas width hidden by a side panel (split evenly off both edges, since
   *  the canvas shifts to centre in what is left); the fit uses the rest. */
  coveredPx?: number;
}) {
  useSyncExternalStore(driver.subscribe, driver.snapshot, driver.snapshot);
  const vrm = driver.model;
  const editing = driver.editing;
  const { scene, camera, size: viewport } = useThree();
  const joints = driver.joints();

  const figure = useMemo(() => (editing && vrm ? cloneRig(driver) : null), [driver, editing, vrm]);
  const links = useMemo(() => linksFor((b) => joints.has(b)), [joints, vrm]); // eslint-disable-line react-hooks/exhaustive-deps

  // Her standing height and the gap between the figures, read once per session.
  const measure = useMemo(() => {
    if (!vrm || !editing) return null;
    vrm.scene.updateMatrixWorld(true);
    const hips = joints.get("hips")?.getWorldPosition(new THREE.Vector3());
    const headY = joints.get("head")?.getWorldPosition(new THREE.Vector3()).y;
    const footY = joints.get("leftFoot")?.getWorldPosition(new THREE.Vector3()).y ?? 0;
    if (!hips || headY == null) return null;
    const height = Math.max(0.5, headY - footY + 0.15);
    // The view direction at entry. Side placement and framing both use it, so a
    // later re-fit (Studio opening, arms spreading) doesn't measure from the
    // already-moved camera and swing the view round a little more each time.
    const toCam = camera.position.clone().sub(hips).setY(0);
    if (toCam.lengthSq() < 1e-6) toCam.set(0, 0, 1);
    toCam.normalize();
    return { hips, height, reach: armReach(joints, hips, height), floor: footY - 0.08, toCam };
  }, [vrm, editing, joints]); // eslint-disable-line react-hooks/exhaustive-deps -- the camera at entry, read once

  // When an edit (a drag, a keyframe, a reset) spreads her arms wider than
  // they were at entry, the stick figure steps further out once the drag
  // ends; it never creeps closer, so the camera doesn't jump back and forth.
  const [grown, setGrown] = useState<{ for: object; reach: number } | null>(null);
  const draggingNow = useRef(false);
  const refit = () => {
    if (!measure || draggingNow.current) return;
    const now = armReach(joints, measure.hips, measure.height);
    const had = grown?.for === measure ? grown.reach : measure.reach;
    if (now > had * 1.02) setGrown({ for: measure, reach: now });
  };
  const refitRef = useRef(refit);
  useEffect(() => { refitRef.current = refit; });
  // Keyframe seeks, playback and resets set joints without a drag; look a few
  // times a second (six world positions, no state unless she spread wider).
  const frames = useRef(0);
  useFrame(() => { if (++frames.current % 20 === 0) refitRef.current(); });
  const drag = useMemo<DragEvents>(() => ({
    start: () => { draggingNow.current = true; },
    end: () => { draggingNow.current = false; refitRef.current(); },
  }), []);
  const reach = measure ? Math.max(measure.reach, grown?.for === measure ? grown.reach : 0) : 0;

  const showStick = view !== "model";
  const showModel = view !== "stick";
  // Side by side, her outstretched hand and the stick's (with its ring
  // around it) never meet: both reaches plus a clear gap.
  const gap = view === "both" && measure ? reach * 2 + measure.height * 0.1 : 0;

  // The stick figure stands beside her, to the camera's right.
  const side = useMemo(() => {
    if (!measure) return new THREE.Vector3();
    return new THREE.Vector3().crossVectors(_up, measure.toCam).multiplyScalar(gap);
  }, [measure, gap]);
  const shiftDrag = useShiftDrag(driver, figure, side, drag);
  const shiftHeld = useShiftHeld(editing);
  useArrowNudge(driver, editing ? selected : null, (measure?.height ?? 1.6) * 0.012, drag, shiftDrag.hide);

  // Mount the copy rig in the scene root and keep it on her transform plus the side offset.
  useEffect(() => {
    if (!figure) return;
    scene.add(figure.root);
    return () => { scene.remove(figure.root); };
  }, [scene, figure]);

  // Stick-only view hides her body (phone toggle).
  useEffect(() => {
    if (!vrm || !editing || showModel) return;
    return hideBody(vrm.scene);
  }, [vrm, editing, showModel]);

  // Frame the shown figures (both on desktop, one on a phone); hand the view back when done.
  useEffect(() => {
    if (!onFraming) return;
    if (!measure) { onFraming(null); return; }
    // Fit the figures, head to boots, into the band between the top bar and
    // the keyframe bar (screen fractions from the top: [top, 1 - bottom]).
    // The phone bar wraps to more rows, and grows by the ring legend once a
    // joint is selected (about 300 px at 390 wide), so fit above that height.
    const vh = Math.max(1, viewport.height);
    const top = Math.min(0.2, 110 / vh);
    const bottom = view === "both" ? Math.min(0.35, 175 / vh) : Math.min(0.45, 310 / vh);
    const band = 1 - top - bottom;
    const tanV = Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov ?? 44) / 2);
    const aspect = Math.max(1, viewport.width - coveredPx) / vh;
    // World height the whole screen must show, from the figures' height or their combined width.
    const fromH = (measure.height * 1.08) / band;
    const fromW = ((gap + reach * 2) * 1.1) / aspect;
    const span = Math.max(fromH, fromW);
    const dist = span / 2 / tanV;
    // Put the figures' middle at the band's middle rather than the screen's.
    const middle = measure.floor + measure.height * 0.5;
    const bandMiddle = (top + 1 - bottom) / 2;
    const mid = measure.hips.clone().addScaledVector(side, 0.5);
    const tgt = new THREE.Vector3(mid.x, middle - (0.5 - bandMiddle) * span, mid.z);
    const pos = tgt.clone().addScaledVector(measure.toCam, dist);
    onFraming({ pos: [pos.x, pos.y, pos.z], tgt: [tgt.x, tgt.y, tgt.z] });
    return () => onFraming(null);
  }, [view, measure, side, coveredPx, reach]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mirror her joints onto the copy each frame (after her own frame has posed them).
  useFrame(() => {
    if (!figure || !vrm) return;
    const real = vrm.humanoid.normalizedHumanBonesRoot;
    real.updateWorldMatrix(true, false);
    real.matrixWorld.decompose(_pos, _quat, _scale);
    figure.root.position.copy(_pos).add(side);
    figure.root.quaternion.copy(_quat);
    figure.root.scale.copy(_scale);
    for (const [bone, node] of joints) {
      const copy = figure.nodes.get(bone);
      if (!copy) continue;
      copy.quaternion.copy(node.quaternion);
      if (bone === "hips") copy.position.copy(node.position);
    }
    figure.root.updateMatrixWorld(true);
  });

  if (!editing || !vrm) return null;
  const dot = (measure?.height ?? 1.6) * 0.009;
  const selectedNode = selected ? joints.get(selected) : undefined;
  const selectedCopy = selected ? figure?.nodes.get(selected) : undefined;
  // The gizmo scales with screen height; a tall, narrow phone needs a smaller
  // one so an elbow's outer ring stays on screen and off the head.
  const ringSize = view === "both" ? 0.55 : 0.42;
  const moving = driver.tool === "move" && isMovable(selected);
  // Moving a joint needs no rings: hide them while Shift is down or a Shift
  // drag runs, so they don't cover her (they come back on a plain click).
  const ringsHidden = shiftHeld || shiftDrag.active;

  return (
    <>
      {/* Posing happens on the stick figure only; she shows the pose clean. */}
      {showStick && figure && (
        <>
          <StickFigure figure={figure} links={links} size={dot} />
          <Dots nodes={figure.nodes} selected={selected} onSelect={onSelect} onShiftDrag={shiftDrag.begin} size={dot} />
        </>
      )}
      {moving && selected && showStick && selectedCopy && (
        <MoveHandle key={`s-${selected}`} driver={driver} bone={selected} shown={selectedCopy} offset={side} size={ringSize} drag={drag} />
      )}
      {!moving && !ringsHidden && showStick && selectedNode && selectedCopy && (
        <RotateRings
          key={`rs-${selected}`}
          driver={driver}
          object={selectedCopy}
          size={ringSize}
          drag={drag}
          onChange={() => { selectedNode.quaternion.copy(selectedCopy.quaternion); }}
        />
      )}
    </>
  );
}
