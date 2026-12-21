/**
 * TASK-3511: readable rotate rings. three-stdlib's rotate gizmo draws each
 * ring as a 1 px line, washes every ring toward white while one is hovered
 * and dims the rest, so on her the rings read as faint pastel loops. This
 * restyles one gizmo: solid tubes in saturated colors, a thicker grab band,
 * the hovered or dragged ring lit bright, and the others kept in their own
 * color. The bar names what each ring does for the selected joint.
 */
import * as THREE from "three";
import type { PoseBone } from "@/lib/avatarPoseAnimation";

export type RingAxis = "X" | "Y" | "Z" | "E";

/** Ring colors, shared with the bar's legend. */
export const RING_COLOR: Record<RingAxis, string> = {
  X: "#ff4d5e",
  Y: "#36e07a",
  Z: "#4d9dff",
  E: "#e2e8f0",
};
/** The hovered or dragged ring. */
export const RING_ACTIVE = "#ffd400";
const ACTIVE = new THREE.Color(RING_ACTIVE);
const FREE = new THREE.Color("#ffffff");

/**
 * What turning each ring does to a joint, in plain words. The rings follow
 * the joint's own axes on her normalized rig: X runs across her (left to
 * right), Y up her body, Z out of her front.
 */
export function ringMotions(bone: PoseBone): Record<RingAxis, string> {
  const spin = "spin facing you";
  if (bone === "neck" || bone === "head") return { X: "nod", Y: "turn", Z: "tilt", E: spin };
  if (bone === "hips" || bone === "spine" || bone === "chest" || bone === "upperChest") {
    return { X: "bend forward/back", Y: "twist", Z: "lean sideways", E: spin };
  }
  // Arms lie along X in her rest pose.
  if (bone.endsWith("Shoulder")) return { X: "roll", Y: "forward/back", Z: "shrug", E: spin };
  if (bone.endsWith("UpperArm")) return { X: "twist", Y: "swing forward/back", Z: "raise/lower", E: spin };
  if (bone.endsWith("LowerArm")) return { X: "twist forearm", Y: "bend elbow", Z: "bend up/down", E: spin };
  if (bone.endsWith("Hand")) return { X: "twist", Y: "swing forward/back", Z: "flap up/down", E: spin };
  // Legs hang along Y.
  if (bone.endsWith("UpperLeg")) return { X: "kick forward/back", Y: "turn in/out", Z: "out to the side", E: spin };
  if (bone.endsWith("LowerLeg")) return { X: "bend knee", Y: "twist", Z: "bend sideways", E: spin };
  if (bone.endsWith("Foot")) return { X: "toes up/down", Y: "toes in/out", Z: "roll ankle", E: spin };
  return { X: "curl up/down", Y: "turn", Z: "roll", E: spin };
}

/** The parts of three-stdlib's TransformControls this reaches into. */
interface GizmoHost {
  gizmo: {
    gizmo: Record<string, THREE.Object3D>;
    picker: Record<string, THREE.Object3D>;
    updateMatrixWorld: (force?: boolean) => void;
  };
  axis: string | null;
  dragging: boolean;
}

const TUBE = 0.03;
const GRAB = 0.17;

function tubeFor(line: THREE.Line): THREE.Mesh {
  const pos = line.geometry.getAttribute("position");
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < pos.count; i++) pts.push(new THREE.Vector3().fromBufferAttribute(pos, i));
  const closed = pts.length > 2 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-3;
  if (closed) pts.pop();
  const curve = new THREE.CatmullRomCurve3(pts, closed);
  const old = line.material as THREE.LineBasicMaterial;
  const mat = new THREE.MeshBasicMaterial({
    color: old.color, transparent: true, opacity: 1, depthTest: false, depthWrite: false,
    side: THREE.DoubleSide, fog: false, toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length * 2, TUBE, 6, closed), mat);
  mesh.name = line.name;
  mesh.renderOrder = line.renderOrder;
  return mesh;
}

function grabBand(name: RingAxis, radius: number): THREE.Mesh {
  const g = new THREE.TorusGeometry(radius, GRAB, 4, 32);
  const r = name === "X" ? [0, -Math.PI / 2, -Math.PI / 2] : name === "Y" ? [Math.PI / 2, 0, 0] : name === "Z" ? [0, 0, -Math.PI / 2] : [0, 0, 0];
  g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(r[0], r[1], r[2])));
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ visible: false }));
  m.name = name;
  return m;
}

/**
 * Restyle a TransformControls' rotate rings in place and report the ring
 * under the pointer (or being dragged). Returns the undo listener cleanup.
 */
export function styleRotateRings(controls: unknown, onAxis: (axis: RingAxis | null) => void): () => void {
  const host = controls as GizmoHost & THREE.EventDispatcher<{ "axis-changed": { value: string | null } }>;
  const giz = host.gizmo;
  const rotate = giz?.gizmo?.rotate;
  const picker = giz?.picker?.rotate;
  if (!rotate || !picker) return () => {};

  for (const child of [...rotate.children]) {
    if (!(child instanceof THREE.Line)) continue;
    rotate.add(tubeFor(child));
    rotate.remove(child);
  }
  for (const child of [...picker.children]) {
    const name = child.name as RingAxis;
    if (name !== "X" && name !== "Y" && name !== "Z" && name !== "E") continue;
    picker.add(grabBand(name, name === "E" ? 1.25 : 1));
    picker.remove(child);
  }

  const base = (name: string) => (name === "XYZE" ? FREE : new THREE.Color(RING_COLOR[name as RingAxis] ?? "#ffffff"));
  const colors = new Map<string, THREE.Color>();
  const original = giz.updateMatrixWorld;
  giz.updateMatrixWorld = (force?: boolean) => {
    original(force);
    const axis = host.axis;
    for (const h of rotate.children as THREE.Mesh[]) {
      const mat = h.material as THREE.MeshBasicMaterial;
      if (!mat?.color) continue;
      let c = colors.get(h.name);
      if (!c) { c = base(h.name); colors.set(h.name, c); }
      const lit = axis != null && axis === h.name;
      mat.color.copy(lit ? ACTIVE : c);
      mat.opacity = h.name === "XYZE" ? 0.25 : !axis || lit ? 1 : 0.45;
    }
  };

  const onChange = (e: { value: string | null }) => {
    const v = e.value;
    onAxis(v === "X" || v === "Y" || v === "Z" || v === "E" ? v : null);
  };
  host.addEventListener("axis-changed", onChange);
  return () => {
    host.removeEventListener("axis-changed", onChange);
    giz.updateMatrixWorld = original;
    onAxis(null);
  };
}
