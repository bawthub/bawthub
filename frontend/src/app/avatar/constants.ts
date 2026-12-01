import * as THREE from "three";
import type { Preset, MaterialOverrides } from "./types";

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
  opts: { fov?: number; aspect?: number } = {},
): Preset[] {
  const box = computeRenderedBox(scene);
  if (box.isEmpty()) return FALLBACK_PRESETS;

  const { fov = DEFAULT_FOV, aspect = 1 } = opts;
  const size = box.getSize(new THREE.Vector3());
  const height = size.y;
  const minY = box.min.y, maxY = box.max.y;
  const cx = (box.min.x + box.max.x) / 2;

  // Crop top with guaranteed headroom above the crown (clears hair/accessories
  // that overshoot the bbox, and gives portrait crops proper composition).
  const headTop = maxY + height * HEADROOM_FRACTION;

  // ── Full Body: frame the entire silhouette, aspect-aware ──
  const fullCenterY = (minY + maxY) / 2;
  const fullZ = fitDistance(size.x / 2, height / 2, fov, aspect, 1.06);

  // ── Upper Body: hip→head portrait crop (the primary view) ──
  // Crop spans hip line → headTop (crown + headroom). Headroom is explicit, so
  // pad = 1.0 — no extra fudge needed.
  const upperBottom = minY + height * HIP_FRACTION;
  const upperCenterY = (upperBottom + headTop) / 2;
  const upperHalfH = (headTop - upperBottom) / 2;
  // Portrait width proportional to crop height → arms never drive the zoom.
  // 0.8 keeps height the binding axis in landscape while letting width bind on
  // portrait/narrow viewports.
  const upperHalfW = upperHalfH * 0.8;
  const upperZ = fitDistance(upperHalfW, upperHalfH, fov, aspect, 1.0);

  // ── Face: frame chin → headTop (crown + headroom), so hair isn't clipped ──
  const faceBottom = minY + height * FACE_FRACTION;
  const faceCenterY = (faceBottom + headTop) / 2;
  const faceHalfH = (headTop - faceBottom) / 2;
  const faceHalfW = faceHalfH * 0.8;
  const faceZ = fitDistance(faceHalfW, faceHalfH, fov, aspect, 1.0);

  return [
    { id: "auto-full",  name: "Full Body",  pos: [cx, fullCenterY, fullZ],   tgt: [cx, fullCenterY, 0] },
    { id: "auto-upper", name: "Upper Body", pos: [cx, upperCenterY, upperZ], tgt: [cx, upperCenterY, 0] },
    { id: "auto-face",  name: "Face",       pos: [cx, faceCenterY, faceZ],   tgt: [cx, faceCenterY, 0] },
  ];
}

export const DEFAULT_MATERIAL_OVERRIDES: MaterialOverrides = {
  materialVisibility: {},
  colorTints: {},
  shininess: 30,
};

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
