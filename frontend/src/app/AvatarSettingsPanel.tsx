"use client";

import { useState, useCallback } from "react";
import {
  Eye,
  EyeOff,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Save,
  Trash2,
  Plus,
  Check,
  X,
  FolderOpen,
  Pencil,
} from "lucide-react";
import type {
  ModelDiscovery,
  MeshInfo,
  MorphTargetInfo,
  MaterialInfo,
  MaterialOverrides,
} from "./AvatarViewer";
import { styleOffKey, type StyleControlSpec } from "./avatar/styleLayers";
import { ModelControlRows } from "./avatar/ModelControlRows";
import { controlDisplayLabel, meshLinkedRowOn, meshLinkedToggles, withMeshLinkedSwitch } from "./avatar/modelControls";
import ColorSwatchInput from "./_components/ColorSwatchInput";
import { LockButton } from "./avatar/LockButton";
import { keepLockedStyle, lockKey, type StyleLocks } from "./avatar/styleLocks";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ModelSettingsPreset {
  id: string;
  name: string;
  /** What it wears, e.g. "brown blouse, skirt, socks"; bots read it to choose. */
  description?: string | null;
  meshVisibility: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides?: MaterialOverrides;
}

type ToggleTab = "meshes" | "morphs" | "style";

// ─── Mesh name categorization ────────────────────────────────────────────────

const MESH_CATEGORIES: [string, RegExp][] = [
  ["Body (SFW)", /^body.sfw/i],
  ["Body", /^body/i],
  ["Hair", /hair/i],
  ["Ears & Tail", /ear|tail|fluff/i],
  ["Tops", /panties.tops|vest|jacket|bodysuit|top|shirt|sweater|dress|blouse/i],
  ["Bottoms", /short|skirt|pant|legging|panty|panties|brief/i],
  ["Accessories", /accessor|strap|glove|collar|harness|lace|bikini|fishnet/i],
  ["Footwear", /shoe|heel|sock|warmer|sneaker|boot/i],
  ["Other", /.*/],
];

function categorizeMesh(name: string): string {
  for (const [cat, re] of MESH_CATEGORIES) {
    if (re.test(name)) return cat;
  }
  return "Other";
}

// ─── Morph name categorization ───────────────────────────────────────────────

const MORPH_CATEGORIES: [string, RegExp][] = [
  ["Emotions", /^emotion/i],
  ["Eye Shape", /^eyes?\s*shape/i],
  ["Eyeballs", /^eyeball/i],
  ["Eyes", /^eyes?\s*-|^look\s|^eyes?\s*-\s*bigger|^blink/i],
  ["Mouth", /^mouth|^aa$|^oh$|^ch$/i],
  ["Tongue", /^tongue/i],
  ["Teeth & Lips", /^teeth|^lips/i],
  ["Eyebrows", /^eyebrow/i],
  ["Face Shape", /^face/i],
  ["Ears", /^ear/i],
  ["Body Shape", /^abbs$|^body\s*muscle|^big\s|^small\s|^thin$|^thiq/i],
  [
    "NSFW",
    /coochy|butt\s*hole|nipple|boob\s*squish|^cocka$/i,
  ],
  [
    "Clothing Fit",
    /^thin$|^shoes$|^bodysuit$|^collar$|^straps$|^cocka$|^top$|^top\s*2$|^jacket$|^expand$/i,
  ],
  ["Hair Style", /^bang/i],
  ["Visemes", /^vrc\.v_|^viseme_/i],
  [
    "Face Tracking",
    /^(nose|cheek|jaw|mouth(closed|upper|lower|smile|frown|stretch|raiser|dimple|press|tightener|left|right)$|lip(pucker|funnel|suck)|eye(closed|squint|wide|look|dilation|constrict)|brow(inner|outer|down)|tongue(out|down|up|left|right))/i,
  ],
  [
    "Face Tracking",
    /^(NoseSneer|CheekSquint|CheekPuff|CheekSuck|JawOpen|JawForward|JawLeft|JawRight|MouthClosed|MouthUpperUp|MouthLowerDown|MouthSmile|MouthFrown|MouthStretch|LipPucker|LipFunnel|LipSuck|MouthRaiser|MouthDimple|MouthPress|MouthTightener|MouthLeft|MouthRight|EyeClosed|EyeSquint|EyeWide|EyeLookUp|EyeLookDown|EyeLookOut|EyeLookIn|BrowInnerUp|BrowOuterUp|BrowDown|TongueOut|TongueDown|TongueUp|TongueLeft|TongueRight|EyeDilation|EyeConstrict|Frown|Teeth|\*\*UE)/,
  ],
  ["Other", /.*/],
];

function categorizeMorph(name: string, meshName?: string): string {
  const clothingMeshes = [
    "Socks_and_Warmers",
    "Straps",
    "Panties-Tops",
    "Heels",
    "Bodysuit",
    "Gloves",
    "Shorts",
    "Jacket",
    "Vest",
  ];
  if (meshName && clothingMeshes.includes(meshName)) return "Clothing Fit";
  if (meshName === "Hair") return "Hair Style";
  if (meshName === "Accessories") return "Accessories";
  for (const [cat, re] of MORPH_CATEGORIES) {
    if (re.test(name)) return cat;
  }
  return "Other";
}

// ─── Material categorization ────────────────────────────────────────────────

const MATERIAL_CATEGORIES: [string, RegExp][] = [
  ["Skin & Face", /^skin|^face|^transparent/i],
  ["Eyes", /^eye/i],
  ["Hair", /^hair|^2nd hair/i],
  ["Face Accessories", /^blindfold|^lense/i],
  [
    "Clothing",
    /^panties|^jacket|^fbs|^gloves(?!.*metal)|^material$|^top(?!.*001)|^warmers|^heels(?!.*metal)|^bodysuit(?!.*metal)|^thunderhigh/i,
  ],
  ["Accessories", /^straps(?!.*metal)|^jumpy/i],
  ["Metals", /metal|^gold/i],
  ["Other", /.*/],
];

/** Heading of the model-declared style controls section. */
const STYLE_CONTROLS_HEADING = "Skin & face";

/**
 * A material group whose name matches another section's heading (ignoring
 * case) is labelled "<heading> materials", so two sections never read alike.
 */
function materialHeading(cat: string, hasStyleControls: boolean): string {
  return hasStyleControls && cat.toLowerCase() === STYLE_CONTROLS_HEADING.toLowerCase()
    ? `${STYLE_CONTROLS_HEADING} materials`
    : cat;
}

/** A group the model declares for the material wins over the name rules. */
function categorizeMaterial(name: string, declared?: Record<string, string>): string {
  const group = declared?.[name];
  if (group) return group;
  for (const [cat, re] of MATERIAL_CATEGORIES) {
    if (re.test(name)) return cat;
  }
  return "Other";
}

const MATERIAL_DISPLAY_NAMES: Record<string, string> = {
  Blindfold: "Blindfold",
  Lense: "Glasses / Lenses",
  JUMPY: "Dogtag (JumpFXV)",
  "2nd Hair": "Hair Highlight",
  "Hair Ears Tail": "Hair / Ears / Tail",
  Transparent: "Tears / Effects",
  FBS1: "Bodysuit Fabric",
  ThunderHightops: "Sneakers",
};

function materialDisplayName(mat: MaterialInfo): string {
  const clean = mat.materialName.replace(/\.\d+$/, "");
  return MATERIAL_DISPLAY_NAMES[clean] ?? clean;
}

// ─── Model style controls (skin, tattoos, face, Add light) ───────────────────

export function StyleControlRows({
  controls,
  values,
  collapsed,
  onToggleCollapsed,
  onChange,
  filter = "",
  locks,
  onToggleLock,
}: {
  controls: StyleControlSpec[];
  values: Record<string, number> | undefined;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onChange: (next: Record<string, number> | undefined) => void;
  /** Locked settings (see styleLocks.ts); Reset keeps them */
  locks?: StyleLocks;
  onToggleLock?: (key: string) => void;
  /** Lower-cased search text; rows whose label doesn't match are hidden */
  filter?: string;
}) {
  const valueOf = (c: StyleControlSpec) => values?.[c.id] ?? c.default;
  // A switchable slider's own switch; off keeps the amount for when it's back on.
  const isOff = (c: StyleControlSpec) => !!c.switch && values?.[styleOffKey(c.id)] === 1;
  const byId = new Map(controls.map((c) => [c.id, c]));
  const changed = controls.some((c) => valueOf(c) !== c.default || isOff(c));
  const set = (id: string, v: number) => onChange({ ...(values ?? {}), [id]: v });
  const setOff = (id: string, off: boolean) => {
    const next = { ...(values ?? {}) };
    if (off) next[styleOffKey(id)] = 1; else delete next[styleOffKey(id)];
    onChange(next);
  };
  // A matching row keeps its parent visible for context; the group name
  // matching shows everything.
  let shown = controls;
  const heading = controls.some((c) => c.morphPair) ? "Body, skin & face" : STYLE_CONTROLS_HEADING;
  if (filter && !heading.toLowerCase().includes(filter)) {
    const keep = new Set<string>();
    for (const c of controls) {
      if (!c.label.toLowerCase().includes(filter)) continue;
      keep.add(c.id);
      if (c.parent) keep.add(c.parent);
    }
    shown = controls.filter((c) => keep.has(c.id));
  }
  if (shown.length === 0) return null;
  return (
    <div>
      <div className="flex items-center gap-1.5 px-1 py-1">
        <button
          onClick={onToggleCollapsed}
          className="flex items-center gap-1.5 flex-1 min-w-0 text-left text-caption font-semibold text-white/60 hover:text-white/90"
        >
          {collapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          {heading} ({controls.length})
        </button>
        {changed && (
          <button
            onClick={() => onChange(keepLockedStyle(values, locks))}
            className="text-white/25 hover:text-white/60 shrink-0"
            title={`Reset ${heading.toLowerCase()}`}
          >
            <RotateCcw className="h-2.5 w-2.5" />
          </button>
        )}
      </div>
      {!collapsed && (
        <div className="flex flex-col gap-1.5 ml-2">
          {shown.map((c) => {
            const v = valueOf(c);
            const parent = c.parent ? byId.get(c.parent) : undefined;
            const disabled = parent ? valueOf(parent) === 0 : false;
            return (
              <div key={c.id} className={`flex items-center gap-2 px-1${parent ? " ml-3" : ""}`}>
              <div
                className={`flex flex-wrap items-center gap-x-2 gap-y-1 flex-1 min-w-0${disabled ? " opacity-40" : ""}`}
                title={disabled && parent ? `${parent.label} is off` : undefined}
              >
                {c.kind === "choice" && c.options ? (
                  <>
                    <span className="text-caption text-white/60 truncate min-w-[6rem] flex-1">{c.label}</span>
                    {/* Swatches: a 20px dot in a 24px target (44px on touch,
                        spaced apart). The row grows to fit, so no target
                        overlaps a neighbouring row or swatch. */}
                    <div
                      role="radiogroup"
                      aria-label={c.label}
                      className={`flex items-center shrink-0 ${c.options.every((o) => o.swatch) ? "gap-1 pointer-coarse:gap-2" : "gap-1.5"}`}
                    >
                      {c.options.map((o, i) => {
                        const selected = Math.round(v) === i;
                        return (
                          <button
                            key={o.label}
                            role="radio"
                            aria-checked={selected}
                            aria-label={o.label}
                            title={o.label}
                            disabled={disabled}
                            onClick={() => set(c.id, i)}
                            className={o.swatch
                              ? "group/swatch h-6 w-6 pointer-coarse:h-11 pointer-coarse:w-11 flex items-center justify-center rounded-full shrink-0"
                              : `px-1.5 rounded text-caption ${selected ? "bg-cyan-400/20 text-cyan-200" : "text-white/40 hover:text-white/70"}`}
                          >
                            {o.swatch ? (
                              <span
                                aria-hidden
                                className={`h-5 w-5 rounded-full border ${selected ? "border-cyan-400 ring-1 ring-cyan-400/70" : "border-white/20 group-hover/swatch:border-white/50"}`}
                                style={{ backgroundColor: `rgb(${o.swatch.map((x) => Math.round(Math.min(1, x) * 255)).join(",")})` }}
                              />
                            ) : o.label}
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : c.kind === "toggle" ? (
                  <button
                    role="switch"
                    aria-checked={v > 0}
                    onClick={() => set(c.id, v > 0 ? 0 : 1)}
                    disabled={disabled}
                    className="flex items-center gap-2 flex-1 min-w-0 text-left"
                  >
                    {v > 0 ? (
                      <Eye className="h-3 w-3 text-cyan-400/70 shrink-0" />
                    ) : (
                      <EyeOff className="h-3 w-3 text-white/20 shrink-0" />
                    )}
                    <span className={`text-caption truncate ${v > 0 ? "text-white/70" : "text-white/30 line-through"}`}>
                      {c.label}
                    </span>
                  </button>
                ) : (
                  <>
                    {c.switch ? (
                      <button
                        role="switch"
                        aria-checked={!isOff(c)}
                        aria-label={c.label}
                        onClick={() => setOff(c.id, !isOff(c))}
                        disabled={disabled}
                        className="flex items-center gap-2 flex-1 min-w-0 text-left"
                      >
                        {isOff(c) ? (
                          <EyeOff className="h-3 w-3 text-white/20 shrink-0" />
                        ) : (
                          <Eye className="h-3 w-3 text-cyan-400/70 shrink-0" />
                        )}
                        <span className={`text-caption truncate ${isOff(c) ? "text-white/30 line-through" : "text-white/60"}`}>
                          {c.label}
                        </span>
                      </button>
                    ) : (
                      <span className="text-caption text-white/60 truncate min-w-0 flex-1">{c.label}</span>
                    )}
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={v}
                      disabled={disabled || isOff(c)}
                      aria-label={`${c.label} amount`}
                      onChange={(e) => set(c.id, parseFloat(e.target.value))}
                      className={`w-24 ${c.morphPair ? "h-11 touch-pan-y" : "h-1"} accent-cyan-400 shrink-0${isOff(c) ? " opacity-40" : ""}`}
                    />
                    <span className="text-caption text-white/30 w-8 text-right tabular-nums">
                      {Math.round(v * 100)}%
                    </span>
                  </>
                )}
              </div>
              {onToggleLock && (
                <LockButton locked={!!locks?.has(lockKey.style(c.id))} label={c.label} onToggle={() => onToggleLock(lockKey.style(c.id))} />
              )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Toggle Panel (mesh visibility + morph sliders + style) ──────────────────

export function TogglePanel({
  discovery,
  meshVisibility,
  morphOverrides,
  materialOverrides,
  activeTab,
  searchFilter,
  onMeshToggle,
  onMorphChange,
  onMaterialChange,
  onResetMorphs,
  onResetMeshes,
  onResetMaterials,
  locks,
  onToggleLock,
}: {
  discovery: ModelDiscovery | null;
  meshVisibility: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides: MaterialOverrides;
  activeTab: ToggleTab;
  searchFilter: string;
  onMeshToggle: (name: string, visible: boolean) => void;
  onMorphChange: (key: string, value: number) => void;
  onMaterialChange: (overrides: Partial<MaterialOverrides>) => void;
  onResetMorphs: () => void;
  onResetMeshes: () => void;
  onResetMaterials: () => void;
  /** Locked settings (see styleLocks.ts): presets and Reset leave them alone */
  locks?: StyleLocks;
  onToggleLock?: (key: string) => void;
}) {
  const lock = (key: string, label: string) =>
    onToggleLock ? <LockButton locked={!!locks?.has(key)} label={label} onToggle={() => onToggleLock(key)} /> : null;
  const [collapsedCats, setCollapsedCats] = useState<Set<string>>(new Set());

  if (!discovery) {
    return (
      <p className="text-white/40 text-body text-center py-8">
        Loading model…
      </p>
    );
  }

  const toggleCat = (cat: string) => {
    setCollapsedCats((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const filter = searchFilter.toLowerCase();
  // Menu toggles a Toggles row stands in for (shoes that reshape the foot).
  const linked = meshLinkedToggles(discovery.modelControls);
  const linkedParams = new Set([...linked.values()].map((l) => l.param));
  const menuControls = discovery.modelControls && linkedParams.size
    ? { ...discovery.modelControls, controls: discovery.modelControls.controls.filter((c) => !c.param || c.kind !== "toggle" || !linkedParams.has(c.param)) }
    : discovery.modelControls;

  // ── Meshes tab ──
  const filteredMeshes = discovery.meshes.filter(
    (m) => !filter || m.name.toLowerCase().includes(filter)
  );
  const meshesByCat = new Map<string, MeshInfo[]>();
  for (const m of filteredMeshes) {
    const cat = categorizeMesh(m.name);
    if (!meshesByCat.has(cat)) meshesByCat.set(cat, []);
    meshesByCat.get(cat)!.push(m);
  }

  // ── Morphs tab ──
  const filteredMorphs = discovery.morphTargets.filter(
    (mt) =>
      !filter ||
      mt.name.toLowerCase().includes(filter) ||
      mt.meshName.toLowerCase().includes(filter)
  );
  const morphsByCat = new Map<string, MorphTargetInfo[]>();
  for (const mt of filteredMorphs) {
    const cat = categorizeMorph(mt.name, mt.meshName);
    if (!morphsByCat.has(cat)) morphsByCat.set(cat, []);
    morphsByCat.get(cat)!.push(mt);
  }

  return (
    <div className="flex flex-col gap-2">
      {/* Meshes tab */}
      {activeTab === "meshes" && (
        <div className="flex flex-col gap-1">
          <div className="flex justify-between items-center">
            <span className="text-caption text-white/40">Toggle visibility</span>
            <button
              onClick={onResetMeshes}
              className="text-caption text-cyan-400/60 hover:text-cyan-400 flex items-center gap-1"
            >
              <RotateCcw className="h-3 w-3" /> Reset
            </button>
          </div>
          {[...meshesByCat.entries()].map(([cat, meshes]) => (
            <div key={cat}>
              <button
                onClick={() => toggleCat(`mesh_${cat}`)}
                className="flex items-center gap-1.5 w-full text-left px-1 py-1 text-caption font-semibold text-white/60 hover:text-white/90"
              >
                {collapsedCats.has(`mesh_${cat}`) ? (
                  <ChevronRight className="h-3 w-3" />
                ) : (
                  <ChevronDown className="h-3 w-3" />
                )}
                {cat} ({meshes.length})
              </button>
              {!collapsedCats.has(`mesh_${cat}`) && (
                <div className="flex flex-col gap-0.5 ml-2">
                  {meshes.map((m) => {
                    // A piece the menu toggles together with a body reshape
                    // (shoes and the foot shape): this row is that toggle.
                    const link = linked.get(m.name);
                    const visible = link && discovery.modelControls
                      ? meshLinkedRowOn(discovery.modelControls, link, materialOverrides.modelControls, discovery.modelControlsInherited, meshVisibility[m.name])
                      : (meshVisibility[m.name] ?? true);
                    const toggle = () => {
                      onMeshToggle(m.name, !visible);
                      if (link) onMaterialChange({ modelControls: withMeshLinkedSwitch(link, materialOverrides.modelControls, !visible) });
                    };
                    return (
                      <div key={m.uuid} className="flex items-center gap-1">
                      <button
                        onClick={toggle}
                        className={`flex flex-1 min-w-0 items-center gap-2 px-2 py-1 rounded text-caption transition-all ${
                          visible
                            ? "text-white/80 hover:bg-white/5"
                            : "text-white/30 hover:bg-white/5 line-through"
                        }`}
                      >
                        {visible ? (
                          <Eye className="h-3 w-3 text-cyan-400/70 shrink-0" />
                        ) : (
                          <EyeOff className="h-3 w-3 text-white/20 shrink-0" />
                        )}
                        <span className="truncate">{link ? controlDisplayLabel(link.control) : m.name}</span>
                        {m.hasMorphs && (
                          <span className="ml-auto text-white/20 text-caption">
                            {m.morphCount} morphs
                          </span>
                        )}
                      </button>
                      {lock(lockKey.mesh(m.name), m.name)}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Morphs tab */}
      {activeTab === "morphs" && (
        <div className="flex flex-col gap-1">
          <div className="flex justify-between items-center">
            <span className="text-caption text-white/40">Blend shape values</span>
            <button
              onClick={onResetMorphs}
              className="text-caption text-cyan-400/60 hover:text-cyan-400 flex items-center gap-1"
            >
              <RotateCcw className="h-3 w-3" /> Reset
            </button>
          </div>
          {[...morphsByCat.entries()].map(([cat, morphs]) => {
            const seen = new Set<string>();
            const unique = morphs.filter((mt) => {
              if (seen.has(mt.name)) return false;
              seen.add(mt.name);
              return true;
            });
            return (
              <div key={cat}>
                <button
                  onClick={() => toggleCat(`morph_${cat}`)}
                  className="flex items-center gap-1.5 w-full text-left px-1 py-1 text-caption font-semibold text-white/60 hover:text-white/90"
                >
                  {collapsedCats.has(`morph_${cat}`) ? (
                    <ChevronRight className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                  {cat} ({unique.length})
                </button>
                {!collapsedCats.has(`morph_${cat}`) && (
                  <div className="flex flex-col gap-1 ml-2">
                    {unique.map((mt) => {
                      const key = `${mt.meshName}::${mt.name}`;
                      const value = morphOverrides[key] ?? mt.defaultValue ?? 0;
                      return (
                        <div
                          key={key}
                          className="flex items-center gap-2 px-1"
                        >
                          <span
                            className="text-caption text-white/60 truncate min-w-0 flex-1"
                            title={`${mt.meshName} → ${mt.name}`}
                          >
                            {mt.name}
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.01}
                            value={value}
                            onChange={(e) =>
                              onMorphChange(key, parseFloat(e.target.value))
                            }
                            className="w-20 h-1 accent-cyan-400 shrink-0"
                          />
                          <span className="text-caption text-white/30 w-7 text-right tabular-nums">
                            {value.toFixed(2)}
                          </span>
                          {lock(lockKey.morph(key), mt.name)}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Style tab */}
      {activeTab === "style" && discovery && (
        <div className="flex flex-col gap-3">
          <div className="flex justify-between items-center">
            <span className="text-caption text-white/40">Materials & colors</span>
            <button
              onClick={onResetMaterials}
              className="text-caption text-cyan-400/60 hover:text-cyan-400 flex items-center gap-1"
            >
              <RotateCcw className="h-3 w-3" /> Reset
            </button>
          </div>

          {/* Shininess */}
          <div className="flex items-center gap-2 px-1">
            <span className="text-caption text-white/50 w-16 shrink-0">
              Shininess
            </span>
            <input
              type="range"
              min={0}
              max={150}
              step={1}
              value={materialOverrides.shininess}
              onChange={(e) =>
                onMaterialChange({ shininess: parseFloat(e.target.value) })
              }
              className="flex-1 h-1 accent-cyan-400"
            />
            <span className="text-caption text-white/30 w-8 text-right tabular-nums">
              {materialOverrides.shininess}
            </span>
            {lock(lockKey.shininess(), "Shininess")}
          </div>

          {/* Model-declared skin, face and light controls */}
          {discovery.styleControls && discovery.styleControls.length > 0 && (
            <StyleControlRows
              controls={discovery.styleControls}
              values={materialOverrides.styleControls}
              collapsed={collapsedCats.has("style__skin")}
              onToggleCollapsed={() => toggleCat("style__skin")}
              onChange={(styleControls) => onMaterialChange({ styleControls })}
              filter={filter}
              locks={locks}
              onToggleLock={onToggleLock}
            />
          )}

          {/* Imported avatar menu (toggles, choices, presets) */}
          {menuControls && (
            <ModelControlRows
              spec={menuControls}
              values={materialOverrides.modelControls}
              inherited={discovery.modelControlsInherited}
              onChange={(modelControls) => onMaterialChange({ modelControls })}
              filter={filter}
              locks={locks}
              onToggleLock={onToggleLock}
            />
          )}

          {/* Per-material controls grouped by category */}
          {(() => {
            const byCat = new Map<string, MaterialInfo[]>();
            for (const mat of discovery.materials) {
              if (mat.meshName === "Body_SFW") continue;
              if (filter && !mat.materialName.toLowerCase().includes(filter) && !mat.meshName.toLowerCase().includes(filter) && !materialDisplayName(mat).toLowerCase().includes(filter)) continue;
              const cat = categorizeMaterial(mat.materialName, discovery.materialGroups);
              if (!byCat.has(cat)) byCat.set(cat, []);
              byCat.get(cat)!.push(mat);
            }
            return [...byCat.entries()].map(([cat, mats]) => (
              <div key={cat}>
                <button
                  onClick={() => toggleCat(`style_${cat}`)}
                  className="flex items-center gap-1.5 w-full text-left px-1 py-1 text-caption font-semibold text-white/60 hover:text-white/90"
                >
                  {collapsedCats.has(`style_${cat}`) ? (
                    <ChevronRight className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                  {materialHeading(cat, !!discovery.styleControls?.length)} ({mats.length})
                </button>
                {!collapsedCats.has(`style_${cat}`) && (
                  <div className="flex flex-col gap-1.5 ml-2">
                    {mats.map((mat) => {
                      const key = `${mat.meshName}::${mat.materialName}`;
                      const visible =
                        (materialOverrides.materialVisibility ?? {})[key] ??
                        true;
                      const tint =
                        (materialOverrides.colorTints ?? {})[key] ??
                        mat.origColor;
                      const displayName = materialDisplayName(mat);
                      const meshHidden = meshVisibility[mat.meshName] === false;
                      return (
                        <div
                          key={key}
                          className={`flex items-center gap-2 px-1${meshHidden ? " [&>*:not([aria-pressed])]:opacity-40" : ""}`}
                          title={meshHidden ? `${mat.meshName} mesh is hidden` : undefined}
                        >
                          <button
                            onClick={() => {
                              const next = {
                                ...(materialOverrides.materialVisibility ?? {}),
                                [key]: !visible,
                              };
                              onMaterialChange({ materialVisibility: next });
                            }}
                            className="shrink-0"
                            title={visible ? "Hide" : "Show"}
                          >
                            {visible ? (
                              <Eye className="h-3 w-3 text-cyan-400/70" />
                            ) : (
                              <EyeOff className="h-3 w-3 text-white/20" />
                            )}
                          </button>
                          <span
                            className={`text-caption truncate min-w-0 flex-1 ${visible ? "text-white/70" : "text-white/30 line-through"}`}
                            title={`${mat.meshName} → ${mat.materialName}`}
                          >
                            {displayName}
                          </span>
                          <ColorSwatchInput
                            value={tint}
                            onChange={(hex) => {
                              const next = {
                                ...(materialOverrides.colorTints ?? {}),
                                [key]: hex,
                              };
                              onMaterialChange({ colorTints: next });
                            }}
                            title={`${displayName} tint`}
                          />
                          {tint !== mat.origColor && (
                            <button
                              onClick={() => {
                                const next = {
                                  ...(materialOverrides.colorTints ?? {}),
                                };
                                delete next[key];
                                onMaterialChange({ colorTints: next });
                              }}
                              className="text-white/25 hover:text-white/60 shrink-0"
                              title="Reset color"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                            </button>
                          )}
                          {lock(lockKey.mat(key), displayName)}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ));
          })()}
        </div>
      )}
    </div>
  );
}

// ─── Preset Bar ──────────────────────────────────────────────────────────────

export function PresetBar({
  presets,
  activePresetId,
  modified,
  onLoad,
  onSave,
  onSaveNew,
  onDelete,
  onRename,
}: {
  presets: ModelSettingsPreset[];
  activePresetId: string | null;
  modified: boolean;
  onLoad: (preset: ModelSettingsPreset) => void;
  onSave: (id: string) => void;
  onSaveNew: (name: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, name: string, description: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const activePreset = activePresetId
    ? presets.find((p) => p.id === activePresetId)
    : null;

  const handleCreate = useCallback(() => {
    if (newName.trim()) {
      onSaveNew(newName.trim());
      setNewName("");
      setCreating(false);
    }
  }, [newName, onSaveNew]);

  const handleRename = useCallback((id: string) => {
    if (editName.trim()) {
      onRename(id, editName.trim(), editDescription.trim());
      setEditingId(null);
      setEditName("");
    }
  }, [editName, editDescription, onRename]);

  return (
    <div className="flex flex-col gap-2">
      {/* Active preset indicator */}
      <div className="flex items-center gap-2">
        <FolderOpen className="h-3.5 w-3.5 text-white/30 shrink-0" />
        <span className="text-caption text-white/50">
          {activePreset ? (
            <>
              <span className="text-cyan-300">{activePreset.name}</span>
              {modified && <span className="text-amber-400/70 ml-1">(modified)</span>}
            </>
          ) : (
            <span className="italic">No preset loaded</span>
          )}
        </span>
        {activePreset && modified && (
          <button
            onClick={() => onSave(activePreset.id)}
            className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded text-caption font-medium bg-amber-500/20 text-amber-300/90 hover:bg-amber-500/30 hover:text-amber-200 border border-amber-400/30 transition"
            title="Save current changes to this preset"
          >
            <Save className="h-2.5 w-2.5" /> Save
          </button>
        )}
      </div>

      {/* Preset list */}
      {presets.length > 0 && (
        <div className="flex flex-col gap-0.5 rounded-lg border border-white/8 bg-black/20 p-1">
          {presets.map((p) => {
            const isActive = p.id === activePresetId;
            const isEditing = editingId === p.id;
            const isConfirmingDelete = confirmDeleteId === p.id;

            if (isEditing) {
              return (
                <div key={p.id} className="flex flex-col gap-1 px-2 py-1">
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRename(p.id);
                      if (e.key === "Escape") { setEditingId(null); setEditName(""); }
                    }}
                    autoFocus
                    className="flex-1 min-w-0 px-2 py-0.5 bg-black/40 border border-white/15 rounded text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
                  />
                  <button onClick={() => handleRename(p.id)} className="text-emerald-400/70 hover:text-emerald-400"><Check className="h-3 w-3" /></button>
                  <button onClick={() => { setEditingId(null); setEditName(""); }} className="text-white/40 hover:text-white/70"><X className="h-3 w-3" /></button>
                </div>
                  <input
                    type="text"
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleRename(p.id);
                      if (e.key === "Escape") { setEditingId(null); setEditName(""); }
                    }}
                    maxLength={300}
                    placeholder="What it wears, e.g. brown blouse, skirt, socks"
                    aria-label="Preset description"
                    className="w-full min-w-0 px-2 py-0.5 bg-black/40 border border-white/15 rounded text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
                  />
                </div>
              );
            }

            if (isConfirmingDelete) {
              return (
                <div key={p.id} className="flex items-center gap-2 px-2 py-1.5 bg-red-500/10 rounded">
                  <span className="text-caption text-red-300/80 flex-1">Delete &ldquo;{p.name}&rdquo;?</span>
                  <button
                    onClick={() => { onDelete(p.id); setConfirmDeleteId(null); }}
                    className="px-2 py-0.5 rounded text-caption font-medium bg-red-500/20 text-red-300 hover:bg-red-500/30 border border-red-400/30 transition"
                  >
                    Delete
                  </button>
                  <button
                    onClick={() => setConfirmDeleteId(null)}
                    className="text-white/40 hover:text-white/70"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            }

            return (
              <div
                key={p.id}
                className={`group flex items-center gap-1.5 px-2 py-1.5 rounded text-caption transition ${
                  isActive
                    ? "bg-cyan-500/15 text-cyan-200"
                    : "text-white/60 hover:bg-white/[0.04] hover:text-white/80"
                }`}
              >
                {/* Load button — the whole row */}
                <button
                  onClick={() => onLoad(p)}
                  className="flex-1 min-w-0 text-left truncate"
                  title={p.description ? `Load "${p.name}": ${p.description}` : `Load "${p.name}"`}
                >
                  <span className="block truncate">{p.name}</span>
                  {p.description && <span className="block truncate text-white/35">{p.description}</span>}
                </button>

                {/* Actions — visible on hover */}
                <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                  <button
                    onClick={() => { setEditingId(p.id); setEditName(p.name); setEditDescription(p.description ?? ""); }}
                    title="Rename or describe"
                    className="rounded p-1 text-white/30 hover:bg-white/10 hover:text-white/70 transition"
                  >
                    <Pencil className="h-2.5 w-2.5" />
                  </button>
                  <button
                    onClick={() => setConfirmDeleteId(p.id)}
                    title="Delete"
                    className="rounded p-1 text-white/30 hover:bg-red-500/20 hover:text-red-300 transition"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create new */}
      {creating ? (
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreate();
              if (e.key === "Escape") { setCreating(false); setNewName(""); }
            }}
            placeholder="Preset name…"
            autoFocus
            className="flex-1 min-w-0 px-2.5 py-1 bg-black/30 border border-white/10 rounded-lg text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
          />
          <button onClick={handleCreate} className="text-emerald-400/70 hover:text-emerald-400 p-1"><Check className="h-3.5 w-3.5" /></button>
          <button onClick={() => { setCreating(false); setNewName(""); }} className="text-white/40 hover:text-white/70 p-1"><X className="h-3.5 w-3.5" /></button>
        </div>
      ) : (
        <button
          onClick={() => { setCreating(true); setNewName(""); }}
          className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-caption text-cyan-400/60 hover:text-cyan-400 hover:bg-white/[0.04] border border-dashed border-white/10 hover:border-cyan-400/30 transition"
        >
          <Plus className="h-3 w-3" /> Save current as new preset
        </button>
      )}

      <p className="text-caption text-white/20 leading-relaxed">
        Presets save mesh visibility, blend shapes, and material settings. Changes auto-save to the model but not to presets — use &ldquo;Update&rdquo; to overwrite.
      </p>
    </div>
  );
}
