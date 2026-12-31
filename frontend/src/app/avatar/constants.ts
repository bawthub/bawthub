import * as THREE from "three";
import type { BodyExtent, HeadExtent, Preset } from "./types";

export const TARGET_HEIGHT = 2.6;
export const CENTER_Y = TARGET_HEIGHT / 2;
export const CAM_Z = 4.2;
/** Default FOV used by the Canvas camera */
export const DEFAULT_FOV = 44;

export const FALLBACK_PRESETS: Preset[] = [
  { id: "full",  name: "Full Body",  pos: [0, CENTER_Y, CAM_Z], tgt: [0, CENTER_Y, 0] },
  { id: "upper", name: "Upper Body", pos: [0, 1.9, 2.0],        tgt: [0, 1.9, 0] },
  { id: "face",  name: "Face",       pos: [0, 1.8, 0.9],        tgt: [0, 2.4, 0] },
];

/**
 * Merge user-saved camera angles over the procedural presets by NAME.
 * A saved angle whose name matches a procedural preset (e.g. "Face") REPLACES
 * that button entirely — its saved pos/tgt win, so clicking it uses the saved
 * shot instead of the auto-computed one. Saved angles with a novel name are
 * appended as extra quick-select buttons. Case-insensitive on name.
 */
export function mergeCameraPresets(procedural: Preset[], custom: Preset[]): Preset[] {
  if (custom.length === 0) return procedural;
  const byName = new Map(custom.map((c) => [c.name.trim().toLowerCase(), c]));
  const merged = procedural.map((p) => byName.get(p.name.trim().toLowerCase()) ?? p);
  const proceduralNames = new Set(procedural.map((p) => p.name.trim().toLowerCase()));
  const extras = custom.filter((c) => !proceduralNames.has(c.name.trim().toLowerCase()));
  return [...merged, ...extras];
}

// Anatomical crop fractions (of total model height, measured from the ground).
// VRM/VRoid rigs decouple bone world positions from the rendered mesh, so we
// can't trust skeleton anchors — the bounding box is the one reliable spatial
// truth. These fractions frame a standing humanoid consistently across formats.
const HIP_FRACTION = 0.46;   // hip line ≈ 46% of height → bottom of hip→head crop
const FACE_FRACTION = 0.82;  // jaw/chin ≈ 82% of height → bottom of face crop
const FACE_COMPOSER_CLEARANCE = 0.18;  // Face crop extends this share of its height below the chin
const SHEET_CHEST_HEADS = 0.6;  // Above the conversation sheet, Upper reaches this many head-heights below the chin
const UPPER_CHEST_HEADS = 1.0;  // Upper crop reaches at least this many head-heights below the chin

// Headroom above the head, as a fraction of model height. The precise skinned
// bbox top (maxY) sits right at the crown, so framing exactly to maxY leaves the
// head kissing the top edge — and any hair/ahoge/hat/morph that pokes past the
// bbox clips. Adding explicit headroom clears the crown AND gives the portrait
// proper composition (air above the head, hip at the bottom) instead of jamming
// the head against the top. Extend the crop TOP to maxY + HEADROOM_FRACTION*height.
const HEADROOM_FRACTION = 0.06;

/**
 * True world-space bounds of the RENDERED model.
 *
 * A plain `Box3.setFromObject(scene)` measures a SkinnedMesh's *bind-pose*
 * geometry, which for VRM/VRoid rigs is offset far from what's actually drawn
 * (bind feet at y≈-0.95 while the rendered model stands at y=0) — so framing
 * built on it points the camera at empty space. Passing `precise = true` makes
 * three walk the *deformed* vertices (via `getVertexPosition`) for skinned
 * meshes, giving bounds that match the live pose. This is the whole reason the
 * auto-framing was drifting.
 */
export function computeRenderedBox(scene: THREE.Object3D): THREE.Box3 {
  return new THREE.Box3().setFromObject(scene, true);
}

/**
 * Extent of the rendered head, ears and hair included: every skinned vertex
 * whose strongest bone is `headBone` or one of its descendants. `halfW` is the
 * half-width about `cx` (0 when nothing is skinned to the head); `minY` is the
 * lowest such vertex (Infinity when none), e.g. drooping ear tips.
 */
export function computeHeadExtent(scene: THREE.Object3D, headBone: THREE.Object3D | null | undefined, cx: number): { halfW: number; minY: number } {
  if (!headBone) return { halfW: 0, minY: Infinity };
  const headSet = new Set<THREE.Object3D>();
  headBone.traverse((o) => headSet.add(o));
  scene.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  let half = 0;
  let minY = Infinity;
  scene.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.visible) return;
    const bones = mesh.skeleton.bones;
    const inHead = bones.map((b) => headSet.has(b));
    if (!inHead.some(Boolean)) return;
    const geo = mesh.geometry;
    const si = geo.getAttribute("skinIndex");
    const sw = geo.getAttribute("skinWeight");
    if (!si || !sw) return;
    for (let i = 0; i < si.count; i++) {
      let best = 0, bw = -1;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k);
        if (w > bw) { bw = w; best = si.getComponent(i, k); }
      }
      if (!inHead[best]) continue;
      mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld);
      half = Math.max(half, Math.abs(v.x - cx));
      minY = Math.min(minY, v.y);
    }
  });
  return { halfW: half, minY };
}

/** Side margin around the head when it binds the Upper Body / Face width. */
const HEAD_WIDTH_MARGIN = 1.08;

/**
 * Distance a camera must sit from the target plane so a crop of half-width
 * `halfW` and half-height `halfH` (world units) is fully visible — fitting the
 * BINDING viewport dimension. Aspect-aware, so a straight-on portrait fills a
 * wide viewport instead of leaving unnecessary side dead space.
 */
function fitDistance(halfW: number, halfH: number, fov: number, aspect: number, pad = 1): number {
  const tan = Math.tan((fov * Math.PI) / 360);
  const dForHeight = (halfH * pad) / tan;
  const dForWidth = (halfW * pad) / (tan * aspect);
  return Math.max(dForHeight, dForWidth);
}

/** Share of the canvas height covered at its top and bottom; `sheet` while the conversation sheet is what covers the bottom. */
export interface CoveredShare { top: number; bottom: number; sheet?: boolean }
const FULL_PAD = 1.08;
/** The body never gets less than this share of the canvas, however tall the bars grow. */
const MIN_CLEAR = 0.3;
/** The same above the conversation sheet, which leaves less than that on a phone (TASK-5009). */
const MIN_CLEAR_SHEET = 0.15;

/** How far a camera sits from a body's front, and at what height, to show it head to feet between the bars. */
function fitBetweenBars({ minY, maxY, halfW, fov, aspect }: Omit<BodyExtent, "cx" | "frontZ">, { top, bottom, sheet }: CoveredShare) {
  const clear = Math.max(sheet ? MIN_CLEAR_SHEET : MIN_CLEAR, 1 - top - bottom);
  const distance = fitDistance(halfW, (maxY - minY) / 2 / clear, fov, aspect, FULL_PAD);
  // The gap's middle is (bottom - top) / 2 of the canvas height above its centre.
  const y = (minY + maxY) / 2 - (bottom - top) * distance * Math.tan((fov * Math.PI) / 360);
  return { distance, y };
}

/**
 * TASK-4194: Full, head to feet in the part of the canvas the bars leave
 * clear. The camera stays level and moves up or down with its target, so the
 * body sits mid-gap without tilting.
 */
function fullBodyView(body: BodyExtent, covered: CoveredShare): Pick<Preset, "pos" | "tgt"> {
  const { distance, y } = fitBetweenBars(body, covered);
  return { pos: [body.cx, y, body.frontZ + distance], tgt: [body.cx, y, 0] };
}

/**
 * TASK-4200: the same fit for pose mode, which keeps the direction the camera
 * came from and may show a second figure beside her. `centre` is the middle of
 * the shown figures, `reach` how far her arms stick out, `apart` the distance
 * between the figures.
 */
export function poseBodyView({ body, toCam, centre, reach, apart, fov, aspect, covered }: {
  body: Pick<BodyExtent, "minY" | "maxY" | "halfW" | "frontZ">;
  toCam: THREE.Vector3;
  centre: THREE.Vector3;
  reach: number;
  apart: number;
  fov: number;
  aspect: number;
  covered: CoveredShare;
}): Pick<Preset, "pos" | "tgt"> {
  // Seen from the side, her depth is what spreads across the screen.
  const depth = Math.max(0, body.frontZ - centre.z);
  const [ahead, across] = [Math.abs(toCam.z), Math.abs(toCam.x)];
  const front = ahead * depth + across * body.halfW;
  const halfW = apart / 2 + Math.max(reach, ahead * body.halfW + across * depth);
  const { distance, y } = fitBetweenBars({ minY: body.minY, maxY: body.maxY, halfW, fov, aspect }, covered);
  const tgt = new THREE.Vector3(centre.x, y, centre.z);
  return { pos: tgt.clone().addScaledVector(toCam, front + distance).toArray(), tgt: tgt.toArray() };
}

/** Height of the one-line hint over the message box, with its gap. Fixed, so a spoken reply there never resizes her. */
const HINT_PX = 28;

/**
 * What the bars cover, from their sizes in px. `clipBar` is how far down the
 * clip bar reaches over the model while it stays on screen, else 0. `hint` is
 * set when Upper must make room too (see clearOfBars). `sheet` is how far up
 * the open conversation sheet reaches, else 0.
 */
export function coveredShare({ height, toolbar, clipBar, box, typing, sheet = 0 }: {
  height: number; toolbar: number; clipBar: number; box: number; typing: boolean; sheet?: number;
}): Required<CoveredShare> & { hint: number | null } {
  return {
    top: Math.max(toolbar, clipBar) / height,
    bottom: Math.max(box, sheet) / height,
    sheet: sheet > box,
    hint: typing || clipBar > toolbar ? HINT_PX / height : null,
  };
}

/** Space between the bars and a head kept clear of them, as a share of the canvas height. */
const HEAD_GAP = 0.025;
/** The least share of the canvas her head gets, crown to chin. */
const MIN_HEAD = 0.15;

/**
 * Upper while a phone's keyboard is open (TASK-4606) or the clip bar stays on
 * screen over her (TASK-4212). She moves down until her crown is just below the
 * top bar, and gets smaller only when her chin would then be behind the message
 * box or the hint over it.
 */
function headBelowBar(view: Preset, head: HeadExtent, covered: CoveredShare): Preset {
  const shown = shownAt(view, head);
  if (0.5 - (head.crown - view.pos[1]) / shown >= covered.top + HEAD_GAP) return view;
  return crownBelowBar(view, head, covered);
}

/** World height the canvas shows at her front. */
const shownAt = (view: Preset, { frontZ, fov }: HeadExtent) => (view.pos[2] - frontZ) * 2 * Math.tan((fov * Math.PI) / 360);

/** Crown just below the top bar, and smaller only when `chin` would then be covered. */
function crownBelowBar(view: Preset, { crown, chin, frontZ, fov }: HeadExtent, covered: CoveredShare): Preset {
  const top = covered.top + HEAD_GAP;
  const clear = Math.max(MIN_HEAD, 1 - top - covered.bottom - HEAD_GAP);
  const height = Math.max(shownAt(view, { crown, chin, frontZ, fov }), (crown - chin) / clear);
  const y = crown - (0.5 - top) * height;
  return { ...view, pos: [view.pos[0], y, frontZ + height / (2 * Math.tan((fov * Math.PI) / 360))], tgt: [view.tgt[0], y, view.tgt[2]] };
}

/**
 * Full refitted between the bars, and automatic Upper too when `hint` is given:
 * the share covered by the hint over the message box, while something besides
 * the toolbar takes her room. Above the open conversation sheet, automatic Upper
 * and Face both refit (TASK-5009). Every other view comes back as it is.
 */
export function clearOfBars(preset: Preset, covered: CoveredShare, hint: number | null = null): Preset {
  if (preset.body) return { ...preset, ...fullBodyView(preset.body, covered) };
  if (covered.sheet) return preset.aboveSheet ? crownBelowBar(preset, preset.aboveSheet, covered) : preset;
  return hint != null && preset.head
    ? headBelowBar(preset, preset.head, { top: covered.top, bottom: covered.bottom + hint })
    : preset;
}

/**
 * The view for the framing the user is on. A saved angle that replaced Full,
 * Upper or Face was set up for the whole canvas, so above the open conversation
 * sheet the automatic framing of that name stands in for it (TASK-5009).
 */
export function framingView(active: Preset, auto: Preset[], covered: CoveredShare & { hint: number | null }): Preset {
  const name = active.name.trim().toLowerCase();
  const view = (covered.sheet && auto.find((p) => p.name.trim().toLowerCase() === name)) || active;
  return clearOfBars(view, covered, covered.hint);
}

/**
 * Compute camera presets dynamically from a model's bounding box.
 * Call AFTER the model has been scaled to TARGET_HEIGHT and centered/grounded.
 *
 * The primary "Upper Body" preset is a hip→head portrait crop. Its width is
 * derived from the crop height (NOT the mesh's x-extent) so a T-pose arm spread
 * can never push the camera back; distance is fit against the binding viewport
 * dimension so the subject fills the frame with minimal dead space on the sides.
 */
export function computeAutoPresets(
  scene: THREE.Object3D,
  opts: { fov?: number; aspect?: number; headBone?: THREE.Object3D | null } = {},
): Preset[] {
  const box = computeRenderedBox(scene);
  if (box.isEmpty()) return FALLBACK_PRESETS;

  const { fov = DEFAULT_FOV, aspect = 1, headBone } = opts;
  const size = box.getSize(new THREE.Vector3());
  const height = size.y;
  const minY = box.min.y, maxY = box.max.y;
  const cx = (box.min.x + box.max.x) / 2;

  // Crop top with guaranteed headroom above the crown (clears hair/accessories
  // that overshoot the bbox, and gives portrait crops proper composition).
  const headTop = maxY + height * HEADROOM_FRACTION;

  // ── Full Body: frame the entire silhouette, aspect-aware ──
  // Fit against the box's FRONT face, not the z=0 target plane: parts nearer
  // the camera (feet, muzzle, ears) project larger under perspective, so a
  // fit at z=0 crops the crown and feet of deep models. Shallow models barely
  // move (their max.z is ~0).
  const frontZ = Math.max(0, box.max.z);
  const body: BodyExtent = { minY, maxY, cx, halfW: size.x / 2, frontZ, fov, aspect };

  // ── Upper Body: hip→head portrait crop (the primary view) ──
  // Crop spans hip line → headTop (crown + headroom). Headroom is explicit, so
  // pad = 1.0 — no extra fudge needed.
  // The whole head (ears, hair) must fit: a wide-headed model on a narrow
  // screen pulls back, and ears hanging below the crop floor lower it. Human
  // heads sit inside the existing crop, so their framing is unchanged.
  const head = computeHeadExtent(scene, headBone, cx);
  const headHalfW = head.halfW * HEAD_WIDTH_MARGIN;
  const headFloor = head.minY - height * 0.03;
  // Big-headed (chibi/creature) rigs put the chin far below 82%: the head
  // bone sits at the chin/neck line, so it bounds the crop when it is lower.
  const headBoneY = headBone ? headBone.getWorldPosition(new THREE.Vector3()).y : Infinity;
  const chin = Math.min(minY + height * FACE_FRACTION, headBoneY);
  // Upper always includes the chest below the chin (one head-height), so on
  // big-headed rigs whose hip line sits near the chin the face is not a giant
  // close-up with the mouth under the composer. Humans' hip line is lower, so
  // their crop is unchanged.
  const chestFloor = chin - (headTop - chin) * UPPER_CHEST_HEADS;
  const upperBottom = Math.min(minY + height * HIP_FRACTION, headFloor, chestFloor);
  const upperCenterY = (upperBottom + headTop) / 2;
  const upperHalfH = (headTop - upperBottom) / 2;
  // Portrait width proportional to crop height → arms never drive the zoom.
  // 0.8 keeps height the binding axis in landscape while letting width bind on
  // portrait/narrow viewports. Wide ears may crop on portrait (as on Face):
  // fitting full ear width would pull back to the whole body.
  // Height always binds: on a phone (aspect ≈ 0.46) a width fit pulled the
  // camera back to the whole body, so the sides crop instead.
  const upperHalfW = Math.min(Math.max(upperHalfH * 0.8, Math.min(headHalfW, upperHalfH)), upperHalfH * aspect);
  // Fit from the front of the model, as Full does: a creature's head and ears
  // stick far forward, and a fit at z=0 crops its crown.
  const upperZ = frontZ + fitDistance(upperHalfW, upperHalfH, fov, aspect, 1.0);

  // ── Face: frame chin → headTop (crown + headroom), so hair isn't clipped ──
  // Face keeps its chin crop (long hair would otherwise pull it to the waist).
  // Extra room below the chin so the mouth clears the composer overlay.
  const faceBottom = chin - (headTop - chin) * FACE_COMPOSER_CLEARANCE;
  const faceCenterY = (faceBottom + headTop) / 2;
  const faceHalfH = (headTop - faceBottom) / 2;
  // Face fits the face, not wide ears: on a narrow screen full ear width
  // would pull the camera back to the whole body. Ears may crop there.
  const faceHalfW = Math.max(faceHalfH * 0.8, Math.min(headHalfW, faceHalfH));
  const faceZ = frontZ + fitDistance(faceHalfW, faceHalfH, fov, aspect, 1.0);

  return [
    { id: "auto-full",  name: "Full Body",  ...fullBodyView(body, { top: 0, bottom: 0 }), body },
    { id: "auto-upper", name: "Upper Body", pos: [cx, upperCenterY, upperZ], tgt: [cx, upperCenterY, 0], head: { crown: maxY, chin, frontZ, fov }, aboveSheet: { crown: maxY, chin: chin - (headTop - chin) * SHEET_CHEST_HEADS, frontZ, fov } },
    { id: "auto-face",  name: "Face",       pos: [cx, faceCenterY, faceZ],   tgt: [cx, faceCenterY, 0], aboveSheet: { crown: maxY, chin: faceBottom, frontZ, fov } },
  ];
}

// ─── Suppress known model-loader warnings ────────────────────────────────────
// This filter is app-wide once the avatar code loads, so each pattern must be
// a message only the FBX/VRM loaders emit. Never add generic text here.

const _origWarn = console.warn;
const SUPPRESSED_PATTERNS = [
  "map is not supported in three.js, skipping texture",
  "Vertex has more than 4 skinning weights",
  "Curves of LookAtDegreeMap defined in VRM 0.0 are not supported",
];
console.warn = (...args: unknown[]) => {
  const msg = typeof args[0] === "string" ? args[0] : String(args[0] ?? "");
  if (SUPPRESSED_PATTERNS.some((p) => msg.includes(p))) return;
  _origWarn.apply(console, args);
};
