// TASK-3647: Studio settings grouped by what a thing is (Clothing / Body /
// Other) instead of by control type. Every mesh, material, blend shape, style
// control and menu group is placed in exactly one spot; a clothing piece
// carries its own colors, fit shapes and menu switches.
import type { MeshInfo, MorphTargetInfo, MaterialInfo, MaterialOverrides } from "./types";
import { lockKey, resetStyleControls, type StyleLocks } from "./styleLocks";
import type { StyleControlSpec } from "./styleLayers";
import { computeActions, controlGroups, resolveControlValues, type ControlGroup, type ControlsSpec, type ControlValues } from "./modelControls";

export type BodySection = "Shape" | "Skin" | "Face" | "Eyes" | "Expressions" | "Hair, ears & tail";
export const BODY_SECTIONS: BodySection[] = ["Shape", "Skin", "Face", "Eyes", "Expressions", "Hair, ears & tail"];
export const CLOTHING_SECTIONS = [
  "Tops", "Dresses & one-pieces", "Bottoms", "Underwear & legwear", "Shoes",
  "Accessories", "Jewelry & extras", "Other pieces", "Avatar menu",
] as const;
export type ClothingSection = (typeof CLOTHING_SECTIONS)[number];

/** One card: a piece of clothing (mesh), a material with its own switch, or a
 *  menu group no piece claims. Its settings sit under its toggle. */
export interface PlanItem {
  id: string;
  label: string;
  mesh?: MeshInfo;
  /** Material card: the material's visibility is the card's switch */
  material?: MaterialInfo;
  materials: MaterialInfo[];
  morphs: MorphTargetInfo[];
  menu: ControlGroup[];
  /** Style controls named for this piece (e.g. "Blouse color") */
  styleControls: StyleControlSpec[];
}

export interface PlanSection<N extends string = string> {
  name: N;
  items: PlanItem[];
  /** Body sections: colors, shapes and style controls not tied to a card */
  materials: MaterialInfo[];
  morphs: MorphTargetInfo[];
  styleControls: StyleControlSpec[];
}

export interface SettingsPlan {
  clothing: PlanSection<ClothingSection>[];
  body: PlanSection<BodySection>[];
  /** Talking, face-tracking and unplaced blend shapes (Other → More shapes) */
  advanced: MorphTargetInfo[];
}

const MESH_RULES: [ClothingSection | BodySection, RegExp][] = [
  ["Skin", /^body/i],
  ["Eyes", /^(eye|eyeball|eyelash|lash)|optics?/i],
  ["Face", /^(face|head|teeth|tongue|brow|mouth)/i],
  ["Hair, ears & tail", /hair|\bears?\b|ears?$|tail|fluff|horn/i],
  ["Jewelry & extras", /piercing|earring|necklace|crown|choker|jewel|bracer|bracelet|\bring|nail|chain/i],
  ["Shoes", /shoe|heel|sneaker|boot|sandal|hightop/i],
  ["Underwear & legwear", /pant(y|ies)|brief|\bbra\b|lingerie|underwear|sock|stocking|fishnet|legging|warmer|garter|thong|base[\s_-]*layer/i],
  ["Dresses & one-pieces", /dress|bodysuit|overall|uniform|bikini|onesie|swimsuit|leotard/i],
  ["Tops", /vest|jacket|top|shirt|sweater|blouse|hoodie|\btee\b|tank|coat|cardigan|knit[\W_\d]*$/i],
  ["Bottoms", /short|skirt|pant|jean|trouser/i],
  ["Accessories", /accessor|strap|glove|collar|harness|lace|belt|bag|hat|glasses|lens|mask|blindfold/i],
];

const BODY_SET = new Set<string>(BODY_SECTIONS);
function isBody(s: string): s is BodySection {
  return BODY_SET.has(s);
}

export function meshSection(name: string): ClothingSection | BodySection {
  for (const [s, re] of MESH_RULES) if (re.test(name)) return s;
  return "Other pieces";
}

/** Talking and face-tracking shapes: driven live, kept out of the way. */
const LIVE_SHAPE = /^vrc\.v_|^viseme_|^(aa|oh|ch|ih|ou|ee)$|^mouth|^tongue|^(NoseSneer|CheekSquint|CheekPuff|CheekSuck|JawOpen|JawForward|JawLeft|JawRight|MouthClosed|MouthUpperUp|MouthLowerDown|MouthSmile|MouthFrown|MouthStretch|LipPucker|LipFunnel|LipSuck|MouthRaiser|MouthDimple|MouthPress|MouthTightener|MouthLeft|MouthRight|EyeClosed|EyeSquint|EyeWide|EyeLookUp|EyeLookDown|EyeLookOut|EyeLookIn|BrowInnerUp|BrowOuterUp|BrowDown|TongueOut|TongueDown|TongueUp|TongueLeft|TongueRight|EyeDilation|EyeConstrict|\*\*UE)/i;

const MORPH_RULES: [BodySection | "fit", RegExp][] = [
  ["Expressions", /^emotion|^(blink|smile|frown|angry|sad|surprised?|joy|fun|sorrow)\b/i],
  ["Eyes", /^eyes?\s*shape|^eyeball|^eyes?\s*-|^look\s/i],
  ["Face", /^face|^teeth|^lips?\b|^eyebrow|^brow\s/i],
  ["Hair, ears & tail", /^bang|^hair|^ears?\b|^tail/i],
  ["Shape", /^abbs$|^body\s*muscle|^big\s|^small\s|^thin$|^thiq|^breast|^boob|^butt|^hip|^waist|^thigh|^chest|nipple|coochy|^cocka$/i],
  ["fit", /^shoes$|^bodysuit$|^collar$|^straps$|^top\s*2?$|^jacket$|^expand$/i],
];

function morphRoute(name: string): BodySection | "fit" | "advanced" {
  if (LIVE_SHAPE.test(name)) return "advanced";
  for (const [r, re] of MORPH_RULES) if (re.test(name)) return r;
  return "advanced";
}

const MATERIAL_RULES: [BodySection, RegExp][] = [
  ["Skin", /^skin|^body|^tattoo/i],
  ["Face", /^face|^transparent|^mouth|^teeth|^tongue|^makeup|^brow/i],
  ["Eyes", /^eye|^iris|^pupil|^lid|^lash/i],
  ["Hair, ears & tail", /^hair|^2nd hair|ear\b|ears|tail/i],
];

/** Body section a free-text group name points at, if any. */
function bodyGroupFor(text: string): BodySection | null {
  if (/hair|\bears?\b|tail/i.test(text)) return "Hair, ears & tail";
  if (/\bskin\b|^body\b|tattoo/i.test(text)) return "Skin";
  if (/\beyes?\b/i.test(text)) return "Eyes";
  if (/\bface\b|makeup|mouth/i.test(text)) return "Face";
  return null;
}

function materialRoute(name: string, declared?: string): BodySection | "clothing" {
  if (declared) return bodyGroupFor(declared) ?? "clothing";
  for (const [r, re] of MATERIAL_RULES) if (re.test(name)) return r;
  return "clothing";
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Two names refer to the same piece: one contains the other (3+ chars). */
export function sameThing(a: string, b: string): boolean {
  const x = norm(a), y = norm(b);
  if (x.length < 3 || y.length < 3) return false;
  return x.includes(y) || y.includes(x);
}

export function materialLabel(mat: MaterialInfo): string {
  return mat.materialName.replace(/\.\d+$/, "");
}

export function buildSettingsPlan(input: {
  meshes: MeshInfo[];
  morphTargets: MorphTargetInfo[];
  materials: MaterialInfo[];
  styleControls?: StyleControlSpec[];
  /** Menu with mesh-linked toggles already removed */
  modelControls?: ControlsSpec | null;
  materialGroups?: Record<string, string>;
}): SettingsPlan {
  const empty = <N extends string>(name: N): PlanSection<N> => ({ name, items: [], materials: [], morphs: [], styleControls: [] });
  const clothing = new Map(CLOTHING_SECTIONS.map((n) => [n, empty(n)] as const));
  const body = new Map(BODY_SECTIONS.map((n) => [n, empty(n)] as const));
  const advanced: MorphTargetInfo[] = [];
  const meshItems = new Map<string, PlanItem>();
  const clothingItems: PlanItem[] = [];

  for (const m of input.meshes) {
    const s = meshSection(m.name);
    const item: PlanItem = { id: `mesh:${m.name}`, label: m.name, mesh: m, materials: [], morphs: [], menu: [], styleControls: [] };
    if (isBody(s)) { body.get(s)!.items.push(item); continue; }
    meshItems.set(m.name, item);
    clothing.get(s)!.items.push(item);
    clothingItems.push(item);
  }

  // Body shapes the style controls drive (waist, hips, thighs…) show once,
  // under Body → Shape, never again on each piece that carries the shape.
  const driven = new Set<string>();
  for (const c of input.styleControls ?? []) {
    if (!c.morphPair) continue;
    driven.add(c.morphPair.narrow);
    driven.add(c.morphPair.wide);
    body.get("Shape")!.styleControls.push(c);
  }

  // One row per shape name in each spot (the same shape on several meshes
  // moves together today, as in the old Shapes tab).
  const seen = new Map<string, Set<string>>();
  const place = (bucket: string, list: MorphTargetInfo[], mt: MorphTargetInfo) => {
    let s = seen.get(bucket);
    if (!s) seen.set(bucket, (s = new Set()));
    if (s.has(mt.name)) return;
    s.add(mt.name);
    list.push(mt);
  };
  for (const mt of input.morphTargets) {
    if (driven.has(mt.name)) continue;
    const route = morphRoute(mt.name);
    const piece = meshItems.get(mt.meshName);
    if (piece && route !== "Expressions" && !LIVE_SHAPE.test(mt.name)) {
      place(piece.id, piece.morphs, mt);
    } else if (route === "fit") {
      // A body shape that makes room for a piece (e.g. "Shoes") goes with it.
      const owner = clothingItems.find((i) => sameThing(i.label, mt.name));
      if (owner) place(owner.id, owner.morphs, mt);
      else place("Shape", body.get("Shape")!.morphs, mt);
    } else if (route === "advanced") {
      place("advanced", advanced, mt);
    } else {
      place(route, body.get(route)!.morphs, mt);
    }
  }

  for (const mat of input.materials) {
    const owner = meshItems.get(mat.meshName);
    if (owner) { owner.materials.push(mat); continue; }
    const declared = input.materialGroups?.[mat.materialName];
    const route = materialRoute(materialLabel(mat), declared);
    if (route !== "clothing") { body.get(route)!.materials.push(mat); continue; }
    const s = meshSection(materialLabel(mat));
    // A color named for a face, eye or hair part, or an unrecognized one on such a mesh, is part of it, not clothing.
    const part = s === "Other pieces" ? meshSection(mat.meshName) : s;
    if (!declared && isBody(part) && part !== "Skin") {
      body.get(part)!.materials.push(mat);
      continue;
    }
    // Clothing painted on a shared (body) mesh: its own card, its visibility the switch.
    const item: PlanItem = {
      id: `mat:${mat.meshName}::${mat.materialName}`, label: materialLabel(mat), material: mat,
      materials: [mat], morphs: [], menu: [], styleControls: [],
    };
    clothing.get(isBody(s) ? "Other pieces" : s)!.items.push(item);
    clothingItems.push(item);
  }

  // Other style controls: one named for a piece ("Blouse color") goes on that
  // piece; the rest (skin tone, tattoos…) stay under Body → Skin. Controls in
  // a parent/child chain stay together under Skin.
  const linkedIds = new Set((input.styleControls ?? []).flatMap((c) => c.parent ? [c.id, c.parent] : []));
  for (const c of input.styleControls ?? []) {
    if (c.morphPair) continue;
    const name = c.label.replace(/\s*colou?r\s*$/i, "");
    const owner = linkedIds.has(c.id) ? undefined : clothingItems.find((i) => sameThing(i.label, name));
    (owner ?? body.get("Skin")!).styleControls.push(c);
  }

  if (input.modelControls) {
    for (const g of controlGroups(input.modelControls)) {
      const leaf = g.name.split(" / ").pop() ?? g.name;
      const owner = clothingItems.find((i) => sameThing(i.label, leaf));
      if (owner) { owner.menu.push(g); continue; }
      const item: PlanItem = { id: `menu:${g.name}`, label: g.name, materials: [], morphs: [], menu: [g], styleControls: [] };
      const b = bodyGroupFor(g.name);
      (b ? body.get(b)! : clothing.get("Avatar menu")!).items.push(item);
    }
  }

  return { clothing: [...clothing.values()], body: [...body.values()], advanced };
}

/** What the avatar's menu shows and hides at some control values: node →
 *  shown, and `mesh::material` → shown. A target the menu never names isn't
 *  listed (it is shown, as the file has it). */
export interface MenuVisibility { nodes: Map<string, boolean>; materials: Map<string, boolean> }

export function menuVisibility(spec: ControlsSpec | null | undefined, values?: ControlValues): MenuVisibility {
  const out: MenuVisibility = { nodes: new Map(), materials: new Map() };
  if (!spec) return out;
  for (const a of computeActions(spec, resolveControlValues(spec, values)).values()) {
    if (a.kind === "visible") out.nodes.set(a.node, a.value >= 0.5);
    else if (a.kind === "materialVisible") out.materials.set(`${a.node}::${a.material}`, a.value >= 0.5);
  }
  return out;
}

/** A piece's real visibility: the user's own show/hide and the menu both
 *  have to show it. Mesh keys drop the "__N" split suffix like the viewer. */
export function meshShown(vis: MenuVisibility, name: string, userShown = true): boolean {
  return userShown && (vis.nodes.get(name.replace(/__\d+$/, "")) ?? true);
}

export function materialShown(vis: MenuVisibility, mat: MaterialInfo, userShown = true): boolean {
  return userShown && (vis.materials.get(`${mat.meshName}::${mat.materialName}`) ?? true);
}

/** Everything a section's Reset touches: its cards plus its loose rows. */
export type ResetScope = Pick<PlanSection, "items" | "materials" | "morphs" | "styleControls">;

export interface SectionResetInput {
  materialOverrides: MaterialOverrides;
  meshVisibility: Record<string, boolean>;
  /** The avatar's own show/hide at load; a mesh not listed loads shown */
  defaultMeshVisibility?: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  locks?: StyleLocks;
  /** Menu param that also switches this mesh (mesh-linked toggle) */
  linkedParam?: (meshName: string) => string | undefined;
  /** Reset shininess to this value too (Body -> Skin) */
  shininess?: number;
}

export interface SectionResetPatch {
  material: Partial<MaterialOverrides>;
  meshes: [name: string, visible: boolean][];
  morphs: [key: string, value: number][];
}

/** TASK-3647: one section's Reset. Every piece goes back to how the avatar
 *  loads (shown/hidden as the file and its menu have it), colors, fit, style
 *  and menu switches to their defaults. Locked settings keep their value. */
export function sectionResetPatch(scope: ResetScope, input: SectionResetInput): SectionResetPatch {
  const mo = input.materialOverrides;
  const locked = (k: string) => !!input.locks?.has(k);
  const tints = { ...(mo.colorTints ?? {}) };
  const vis = { ...(mo.materialVisibility ?? {}) };
  const ctrls = { ...(mo.modelControls ?? {}) };
  const meshes: [string, boolean][] = [];
  const morphs: [string, number][] = [];
  const styles: StyleControlSpec[] = [...scope.styleControls];
  const resetMat = (m: MaterialInfo) => {
    const k = `${m.meshName}::${m.materialName}`;
    if (locked(lockKey.mat(k))) return;
    delete tints[k];
    delete vis[k];
  };
  const resetMorph = (mt: MorphTargetInfo) => {
    const k = `${mt.meshName}::${mt.name}`;
    const def = mt.defaultValue ?? 0;
    if (k in input.morphOverrides && input.morphOverrides[k] !== def && !locked(lockKey.morph(k))) morphs.push([k, def]);
  };
  const resetCtrl = (param?: string) => { if (param && !locked(lockKey.ctrl(param))) delete ctrls[param]; };

  for (const it of scope.items) {
    if (it.mesh && !locked(lockKey.mesh(it.mesh.name))) {
      const name = it.mesh.name;
      const def = input.defaultMeshVisibility?.[name] ?? true;
      if ((input.meshVisibility[name] ?? true) !== def) meshes.push([name, def]);
      resetCtrl(input.linkedParam?.(name));
    }
    it.materials.forEach(resetMat);
    it.morphs.forEach(resetMorph);
    styles.push(...it.styleControls);
    for (const g of it.menu) for (const r of g.rows) resetCtrl(r.param);
  }
  scope.materials.forEach(resetMat);
  scope.morphs.forEach(resetMorph);

  const material: Partial<MaterialOverrides> = {
    colorTints: tints, materialVisibility: vis, modelControls: ctrls,
    styleControls: resetStyleControls(mo.styleControls, styles, input.locks),
  };
  if (input.shininess !== undefined && !locked(lockKey.shininess())) material.shininess = input.shininess;
  return { material, meshes, morphs };
}
