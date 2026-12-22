"use client";

// TASK-3647: the Studio's Clothing and Body tabs. Settings are grouped by what
// they belong to (see settingsGroups.ts); a piece's colors, fit shapes and
// menu switches sit right under its own switch. "Changed only" keeps just the
// settings that differ from the model's defaults.
import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Eye, EyeOff, RotateCcw } from "lucide-react";
import type { MaterialInfo, MaterialOverrides, ModelDiscovery, MorphTargetInfo } from "./types";
import { styleOffKey, type StyleControlSpec } from "./styleLayers";
import {
  controlDisplayLabel, explicitParams, meshLinkedRowOn, meshLinkedToggles, resolveControlValues,
  withMeshLinkedSwitch, type ControlsSpec, type MeshLinkedToggle,
} from "./modelControls";
import { MenuRows, shortReason } from "./ModelControlRows";
import { LockButton } from "./LockButton";
import { lockKey, resetStyleControls, type StyleLocks } from "./styleLocks";
import { buildSettingsPlan, materialLabel, materialShown, menuVisibility, meshShown, sectionResetPatch, type PlanItem, type PlanSection, type ResetScope } from "./settingsGroups";
import { StyleControlRows } from "../AvatarSettingsPanel";
import ColorSwatchInput from "../_components/ColorSwatchInput";
import { DEFAULT_MATERIAL_OVERRIDES } from "./constants";

export interface StudioSettingsProps {
  discovery: ModelDiscovery | null;
  meshVisibility: Record<string, boolean>;
  /** The model's own show/hide state; "changed" compares against it */
  defaultMeshVisibility?: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides: MaterialOverrides;
  onMeshToggle: (name: string, visible: boolean) => void;
  onMorphChange: (key: string, value: number) => void;
  onMaterialChange: (overrides: Partial<MaterialOverrides>) => void;
  locks?: StyleLocks;
  onToggleLock?: (key: string) => void;
  /** Search text as typed */
  searchFilter: string;
  changedOnly: boolean;
}

const pretty = (s: string) => s.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
const matKey = (m: MaterialInfo) => `${m.meshName}::${m.materialName}`;
const morphKey = (mt: MorphTargetInfo) => `${mt.meshName}::${mt.name}`;

/** Shared lookups for one render: current values and "is it changed". */
function useSettingsModel(p: StudioSettingsProps) {
  const d = p.discovery;
  const linked = useMemo(() => meshLinkedToggles(d?.modelControls), [d?.modelControls]);
  const menu = useMemo<ControlsSpec | null>(() => {
    const spec = d?.modelControls;
    if (!spec) return null;
    const params = new Set([...linked.values()].map((l) => l.param));
    return params.size
      ? { ...spec, controls: spec.controls.filter((c) => !c.param || c.kind !== "toggle" || !params.has(c.param)) }
      : spec;
  }, [d?.modelControls, linked]);
  const plan = useMemo(() => d ? buildSettingsPlan({
    meshes: d.meshes, morphTargets: d.morphTargets, materials: d.materials,
    styleControls: d.styleControls, modelControls: menu, materialGroups: d.materialGroups,
  }) : null, [d, menu]);

  const mo = p.materialOverrides;
  const menuValues = mo.modelControls;
  const explicit = menu ? explicitParams(menu, menuValues) : new Set<string>();
  const current = menu ? resolveControlValues(menu, { ...d?.modelControlsInherited, ...menuValues }) : {};
  const tint = (m: MaterialInfo) => mo.colorTints?.[matKey(m)] ?? m.origColor;
  const matVisible = (m: MaterialInfo) => mo.materialVisibility?.[matKey(m)] ?? true;
  // "Changed" compares the piece as it shows now with how the avatar loads:
  // its menu at the startup (FX default) values, nothing hidden by hand.
  // A piece the menu hides by default isn't changed just because it's off.
  const loadVis = useMemo(() => menuVisibility(d?.modelControls), [d?.modelControls]);
  const nowVis = useMemo(
    () => menuVisibility(d?.modelControls, { ...d?.modelControlsInherited, ...menuValues }),
    [d?.modelControls, d?.modelControlsInherited, menuValues],
  );
  const startup = useMemo(() => menu ? resolveControlValues(menu, undefined) : {}, [menu]);
  const sameColor = (a?: string, b?: string) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
  const matShownChanged = (m: MaterialInfo) => materialShown(nowVis, m, matVisible(m)) !== materialShown(loadVis, m);
  const matChanged = (m: MaterialInfo) => !sameColor(tint(m), m.origColor) || matShownChanged(m);
  const morphValue = (mt: MorphTargetInfo) => p.morphOverrides[morphKey(mt)] ?? mt.defaultValue ?? 0;
  const morphChanged = (mt: MorphTargetInfo) => morphValue(mt) !== (mt.defaultValue ?? 0);
  const styleValue = (c: StyleControlSpec) => mo.styleControls?.[c.id] ?? c.default;
  const styleChanged = (c: StyleControlSpec) => styleValue(c) !== c.default || mo.styleControls?.[styleOffKey(c.id)] === 1;
  const link = (it: PlanItem): MeshLinkedToggle | undefined => it.mesh ? linked.get(it.mesh.name) : undefined;
  const meshVisible = (name: string, l?: MeshLinkedToggle) => l && d?.modelControls
    ? meshLinkedRowOn(d.modelControls, l, menuValues, d.modelControlsInherited, p.meshVisibility[name])
    : (p.meshVisibility[name] ?? true);
  const itemOn = (it: PlanItem) => it.mesh ? meshVisible(it.mesh.name, link(it)) : it.material ? matVisible(it.material) : true;
  const switchChanged = (it: PlanItem) => {
    if (it.mesh) {
      const name = it.mesh.name;
      return meshShown(nowVis, name, p.meshVisibility[name] ?? true)
        !== meshShown(loadVis, name, p.defaultMeshVisibility?.[name] ?? true);
    }
    return it.material ? matShownChanged(it.material) : false;
  };
  const menuRowChanged = (param?: string) => !!param && current[param] !== startup[param];
  const itemChanged = (it: PlanItem) => switchChanged(it)
    || it.materials.some(matChanged) || it.morphs.some(morphChanged) || it.styleControls.some(styleChanged)
    || it.menu.some((g) => g.rows.some((r) => menuRowChanged(r.param)));
  const scopeChanged = (s: ResetScope) => s.items.some(itemChanged)
    || s.materials.some(matChanged) || s.morphs.some(morphChanged) || s.styleControls.some(styleChanged);
  // One section's Reset (header link): pieces back to how they load,
  // colors/fit/menu to defaults; locked settings stay.
  const resetScope = (s: ResetScope, shininess?: number) => {
    const patch = sectionResetPatch(s, {
      materialOverrides: mo, meshVisibility: p.meshVisibility, defaultMeshVisibility: p.defaultMeshVisibility,
      morphOverrides: p.morphOverrides, locks: p.locks, linkedParam: (name) => linked.get(name)?.param, shininess,
    });
    p.onMaterialChange(patch.material);
    for (const [name, v] of patch.meshes) p.onMeshToggle(name, v);
    for (const [k, v] of patch.morphs) p.onMorphChange(k, v);
  };
  return {
    scopeChanged, resetScope, plan, menu, explicit, current, tint, matVisible, matChanged, morphValue, morphChanged,
    styleChanged, link, itemOn, switchChanged, itemChanged, menuRowChanged,
  };
}
type Model = ReturnType<typeof useSettingsModel>;

// ─── Small rows ─────────────────────────────────────────────────────────────

function Lock({ p, k, label }: { p: StudioSettingsProps; k: string; label: string }) {
  return p.onToggleLock ? <LockButton locked={!!p.locks?.has(k)} label={label} onToggle={() => p.onToggleLock!(k)} /> : null;
}

function ChangedDot({ on }: { on: boolean }) {
  return on ? <span aria-label="Changed" title="Changed from default" className="h-1.5 w-1.5 rounded-full bg-cyan-400 shrink-0" /> : null;
}

function ColorRow({ p, m, mat, label, withSwitch }: { p: StudioSettingsProps; m: Model; mat: MaterialInfo; label: string; withSwitch: boolean }) {
  const key = matKey(mat);
  const mo = p.materialOverrides;
  const visible = m.matVisible(mat);
  const tint = m.tint(mat);
  return (
    <div className="flex items-center gap-2 min-h-8 pointer-coarse:min-h-11">
      {withSwitch && (
        <button
          role="switch"
          aria-checked={visible}
          aria-label={`${label} shown`}
          onClick={() => p.onMaterialChange({ materialVisibility: { ...(mo.materialVisibility ?? {}), [key]: !visible } })}
          className="shrink-0"
        >
          {visible ? <Eye className="h-3 w-3 text-cyan-400/70" /> : <EyeOff className="h-3 w-3 text-white/30" />}
        </button>
      )}
      <span className={`text-caption truncate min-w-0 flex-1 ${visible ? "text-white/60" : "text-white/30 line-through"}`} title={`${mat.meshName} → ${mat.materialName}`}>
        {label}
      </span>
      <ColorSwatchInput
        value={tint}
        onChange={(hex) => p.onMaterialChange({ colorTints: { ...(mo.colorTints ?? {}), [key]: hex } })}
        title={`${label} color`}
      />
      {tint !== mat.origColor && (
        <button
          onClick={() => { const next = { ...(mo.colorTints ?? {}) }; delete next[key]; p.onMaterialChange({ colorTints: next }); }}
          className="text-white/30 hover:text-white/70 shrink-0"
          title="Reset color"
          aria-label={`Reset ${label} color`}
        >
          <RotateCcw className="h-2.5 w-2.5" />
        </button>
      )}
      <Lock p={p} k={lockKey.mat(key)} label={label} />
    </div>
  );
}

function ShapeRow({ p, m, mt }: { p: StudioSettingsProps; m: Model; mt: MorphTargetInfo }) {
  const key = morphKey(mt);
  const v = m.morphValue(mt);
  return (
    <div className="flex items-center gap-2 min-h-8 pointer-coarse:min-h-11">
      <span className="text-caption text-white/60 truncate min-w-0 flex-1" title={`${mt.meshName} → ${mt.name}`}>{mt.name}</span>
      <input
        type="range" min={0} max={1} step={0.01} value={v}
        aria-label={mt.name}
        onChange={(e) => p.onMorphChange(key, parseFloat(e.target.value))}
        className="w-24 h-1 accent-cyan-400 shrink-0 touch-pan-y"
      />
      <span className="text-caption text-white/30 w-8 text-right tabular-nums">{v.toFixed(2)}</span>
      <Lock p={p} k={lockKey.morph(key)} label={mt.name} />
    </div>
  );
}

// ─── One item card ──────────────────────────────────────────────────────────

const matches = (text: string, f: string) => !f || text.toLowerCase().includes(f);

function ItemCard({ p, m, it, filter }: { p: StudioSettingsProps; m: Model; it: PlanItem; filter: string }) {
  const l = m.link(it);
  const label = l ? controlDisplayLabel(l.control) : pretty(it.label);
  const whole = matches(label, filter) || matches(it.label, filter);
  const keep = (text: string, changed: boolean) => (!p.changedOnly || changed) && (whole || matches(text, filter));
  const colorLabel = (mat: MaterialInfo) => it.materials.length === 1 ? "Color" : pretty(materialLabel(mat));
  const mats = it.materials.filter((mat) => keep(`${materialLabel(mat)} color`, m.matChanged(mat)));
  const shapes = it.morphs.filter((mt) => keep(mt.name, m.morphChanged(mt)));
  const style = it.styleControls.filter((c) => keep(c.label, m.styleChanged(c)));
  const groups = it.menu
    .map((g) => ({ ...g, rows: g.rows.filter((r) => keep(`${r.label} ${r.controls.map((c) => controlDisplayLabel(c)).join(" ")}`, m.menuRowChanged(r.param))) }))
    .filter((g) => g.rows.length > 0);
  const subCount = mats.length + style.length + shapes.length + groups.length;
  const changed = m.itemChanged(it);
  if (p.changedOnly && !changed) return null;
  if (filter && !whole && subCount === 0) return null;
  const hasSwitch = !!(it.mesh || it.material);
  const on = m.itemOn(it);
  const open = !hasSwitch || on || !!filter || p.changedOnly;

  const toggle = () => {
    if (it.mesh) {
      p.onMeshToggle(it.mesh.name, !on);
      if (l) p.onMaterialChange({ modelControls: withMeshLinkedSwitch(l, p.materialOverrides.modelControls, !on) });
    } else if (it.material) {
      const key = matKey(it.material);
      p.onMaterialChange({ materialVisibility: { ...(p.materialOverrides.materialVisibility ?? {}), [key]: !on } });
    }
  };
  // Reset the piece's colors, fit and menu switches (not whether it's worn);
  // locked settings stay.
  const subChanged = it.materials.some(m.matChanged) || it.morphs.some(m.morphChanged) || it.styleControls.some(m.styleChanged) || it.menu.some((g) => g.rows.some((r) => m.menuRowChanged(r.param)));
  const reset = () => {
    const mo = p.materialOverrides;
    const locked = (k: string) => !!p.locks?.has(k);
    const tints = { ...(mo.colorTints ?? {}) };
    const vis = { ...(mo.materialVisibility ?? {}) };
    for (const mat of it.materials) {
      const k = matKey(mat);
      if (locked(lockKey.mat(k))) continue;
      delete tints[k];
      if (mat !== it.material) delete vis[k];
    }
    const ctrls = { ...(mo.modelControls ?? {}) };
    for (const g of it.menu) for (const r of g.rows) if (r.param && !locked(lockKey.ctrl(r.param))) delete ctrls[r.param];
    p.onMaterialChange({ colorTints: tints, materialVisibility: vis, modelControls: ctrls, styleControls: resetStyleControls(mo.styleControls, it.styleControls, p.locks) });
    for (const mt of it.morphs) if (m.morphChanged(mt) && !locked(lockKey.morph(morphKey(mt)))) p.onMorphChange(morphKey(mt), mt.defaultValue ?? 0);
  };
  const summary = [
    it.materials.length + it.styleControls.length ? (it.materials.length + it.styleControls.length > 1 ? "Colors" : "Color") : null,
    it.morphs.length ? "Fit" : null,
    ...it.menu.map((g) => pretty(g.name.split(" / ").pop() ?? g.name)),
  ].filter(Boolean).join(" · ");

  return (
    <div data-testid="studio-item" className="rounded-lg border border-white/[0.07] bg-white/[0.02]">
      <div className="flex items-center gap-2 px-2 min-h-9 pointer-coarse:min-h-11">
        {hasSwitch ? (
          <button
            role="switch"
            aria-checked={on}
            aria-label={label}
            onClick={toggle}
            className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-cyan-700" : "bg-white/15"}`}
          >
            <span className={`absolute top-0.5 h-4 w-4 rounded-full transition-all ${on ? "left-[18px] bg-white" : "left-0.5 bg-white/60"}`} />
          </button>
        ) : null}
        <div className="flex-1 min-w-0">
          <span className={`block truncate text-caption ${on ? "text-white/85" : "text-white/40"}`} title={it.label}>{label}</span>
          {!open && summary && <span className="block truncate text-caption text-white/30">{summary}</span>}
        </div>
        {!open && it.materials.slice(0, 3).map((mat) => (
          <span key={matKey(mat)} aria-hidden className="h-4 w-4 rounded-full border border-white/25 shrink-0" style={{ backgroundColor: m.tint(mat) }} />
        ))}
        <ChangedDot on={changed} />
        {open && subChanged && (
          <button onClick={reset} className="text-caption text-cyan-400/60 hover:text-cyan-300 shrink-0 px-1 min-h-8" title={`Reset ${label} colors and fit`}>
            Reset
          </button>
        )}
        {it.mesh && <Lock p={p} k={lockKey.mesh(it.mesh.name)} label={label} />}
        {it.material && <Lock p={p} k={lockKey.mat(matKey(it.material))} label={label} />}
      </div>
      {open && subCount > 0 && (
        <div className="flex flex-col gap-0.5 border-t border-dashed border-white/[0.06] py-1 pl-6 pr-2 pointer-coarse:pl-4">
          {mats.map((mat) => (
            <ColorRow key={matKey(mat)} p={p} m={m} mat={mat} label={colorLabel(mat)} withSwitch={mat !== it.material && it.materials.length > 1} />
          ))}
          {style.length > 0 && (
            <StyleControlRows
              bare controls={style} values={p.materialOverrides.styleControls} collapsed={false} onToggleCollapsed={() => {}}
              onChange={(styleControls) => p.onMaterialChange({ styleControls })}
              locks={p.locks} onToggleLock={p.onToggleLock}
            />
          )}
          {shapes.length > 0 && (it.materials.length > 0 || style.length > 0) && <span className="text-caption text-white/35 pt-1">Fit</span>}
          {shapes.map((mt) => <ShapeRow key={morphKey(mt)} p={p} m={m} mt={mt} />)}
          {groups.map((g) => (
            <div key={g.name} className="flex flex-col">
              {(it.menu.length > 1 || hasSwitch) && <span className="text-caption text-white/35 pt-1">{pretty(g.name.split(" / ").pop() ?? g.name)}</span>}
              {m.menu && (
                <MenuRows
                  spec={m.menu} rows={g.rows} values={p.materialOverrides.modelControls} current={m.current} explicit={m.explicit}
                  onChange={(modelControls) => p.onMaterialChange({ modelControls })}
                  locks={p.locks} onToggleLock={p.onToggleLock}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Sections ───────────────────────────────────────────────────────────────

function SectionHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between pt-3 pb-1 px-0.5">
      <span className="text-caption font-semibold uppercase tracking-wider text-white/45">{children}</span>
      {action}
    </div>
  );
}

/** Section Reset, right side of the heading as in the mockup; only there
 *  when something in the section differs from how the avatar loads. */
function SectionReset({ label, changed, onReset }: { label: string; changed: boolean; onReset: () => void }) {
  if (!changed) return null;
  return (
    <button
      onClick={onReset}
      className="text-caption text-cyan-400/60 hover:text-cyan-300 px-1 min-h-8 pointer-coarse:min-h-11"
      title={`Reset everything in ${label} (locked settings stay)`}
      aria-label={`Reset ${label}`}
    >
      Reset
    </button>
  );
}

function ItemSection({ p, m, s, filter, extra, extraChanged = false, shininess }: {
  p: StudioSettingsProps; m: Model; s: PlanSection; filter: string; extra?: ReactNode;
  /** A loose row outside the plan (Skin shininess) is changed */
  extraChanged?: boolean; shininess?: number;
}) {
  const cards = s.items.map((it) => <ItemCard key={it.id} p={p} m={m} it={it} filter={filter} />);
  // ItemCard returns null when filtered out; count the visible ones the same way.
  const anyCard = s.items.some((it) => {
    if (p.changedOnly && !m.itemChanged(it)) return false;
    if (!filter) return true;
    const l = m.link(it);
    const text = [l ? controlDisplayLabel(l.control) : pretty(it.label), it.label, ...it.materials.map(materialLabel), ...it.styleControls.map((c) => c.label), ...it.morphs.map((x) => x.name),
      ...it.menu.flatMap((g) => g.rows.flatMap((r) => [r.label, ...r.controls.map((c) => controlDisplayLabel(c))]))].join(" ");
    return matches(text, filter);
  });
  if (!anyCard && !extra) return null;
  const changed = m.scopeChanged(s) || extraChanged;
  // "Changed only": a heading with nothing changed under it doesn't show.
  if (p.changedOnly && !changed) return null;
  return (
    <section>
      <SectionHeading action={<SectionReset label={s.name} changed={changed} onReset={() => m.resetScope(s, shininess)} />}>{s.name}</SectionHeading>
      <div className="flex flex-col gap-1.5">
        {extra}
        {anyCard && cards}
      </div>
    </section>
  );
}

function EmptyNote({ changedOnly, filter }: { changedOnly: boolean; filter: string }) {
  return (
    <p className="py-6 text-center text-caption text-white/40">
      {changedOnly && !filter ? "Nothing here is changed from the model's defaults." : "Nothing matches."}
    </p>
  );
}

/** Clothing tab: outfits on top, then one card per piece. */
export function ClothingSettings(props: StudioSettingsProps & { outfits?: ReactNode }) {
  const m = useSettingsModel(props);
  const [showMissing, setShowMissing] = useState(false);
  if (!props.discovery || !m.plan) return <p className="text-white/40 text-body text-center py-8">Loading model…</p>;
  const filter = props.searchFilter.trim().toLowerCase();
  const unsupported = m.menu?.controls.filter((c) => c.status === "unsupported") ?? [];
  const sections = m.plan.clothing.map((s) => <ItemSection key={s.name} p={props} m={m} s={s} filter={filter} />);
  const anything = m.plan.clothing.some((s) => s.items.length > 0);
  return (
    <div className="flex flex-col">
      {!props.changedOnly && !filter && props.outfits}
      {sections}
      {sections.every((x) => x === null) && anything && <EmptyNote changedOnly={props.changedOnly} filter={filter} />}
      {!anything && <p className="py-6 text-center text-caption text-white/40">This model has no clothing pieces to switch.</p>}
      {!filter && !props.changedOnly && unsupported.length > 0 && (
        <div className="pt-2">
          <button
            onClick={() => setShowMissing((s) => !s)}
            aria-expanded={showMissing}
            className="flex items-center gap-1.5 w-full min-h-11 text-left px-1 text-caption text-white/50 hover:text-white/80"
          >
            {showMissing ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
            <span className="truncate">Menu entries not available here ({unsupported.length})</span>
          </button>
          {showMissing && (
            <ul className="ml-3 flex flex-col gap-2 py-1">
              {unsupported.map((c) => (
                <li key={c.id} className="px-1 text-caption text-white/55 break-words">
                  {[...c.group, c.label].join(" / ")}
                  {c.reasons?.length ? <span className="block text-white/45">{shortReason(c.reasons[0])}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** Body tab: shape, skin, face, eyes, expressions, hair/ears/tail. */
export function BodySettings(props: StudioSettingsProps) {
  const m = useSettingsModel(props);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  if (!props.discovery || !m.plan) return <p className="text-white/40 text-body text-center py-8">Loading model…</p>;
  const filter = props.searchFilter.trim().toLowerCase();
  const p = props;
  const mo = p.materialOverrides;
  const defaultShine = DEFAULT_MATERIAL_OVERRIDES.shininess;

  const rendered = m.plan.body.map((s) => {
    const whole = matches(s.name, filter);
    const keep = (text: string, changed: boolean) => (!p.changedOnly || changed) && (whole || matches(text, filter));
    const style = s.styleControls.filter((c) => keep(c.label, m.styleChanged(c)));
    const mats = s.materials.filter((mat) => keep(materialLabel(mat), m.matChanged(mat)));
    const shapes = s.morphs.filter((mt) => keep(mt.name, m.morphChanged(mt)));
    const shine = s.name === "Skin" && keep("Shininess", mo.shininess !== defaultShine);
    const loose = style.length + mats.length + shapes.length + (shine ? 1 : 0);
    const extra = loose > 0 ? (
      <div className="flex flex-col gap-0.5 rounded-lg border border-white/[0.07] bg-white/[0.02] px-2 py-1">
        {style.length > 0 && (
          <StyleControlRows
            controls={style}
            values={mo.styleControls}
            collapsed={collapsed.has(s.name)}
            onToggleCollapsed={() => setCollapsed((c) => { const n = new Set(c); if (n.has(s.name)) n.delete(s.name); else n.add(s.name); return n; })}
            onChange={(styleControls) => p.onMaterialChange({ styleControls })}
            locks={p.locks}
            onToggleLock={p.onToggleLock}
          />
        )}
        {shine && (
          <div className="flex items-center gap-2 min-h-8 pointer-coarse:min-h-11">
            <span className="text-caption text-white/60 flex-1">Shininess</span>
            <input
              type="range" min={0} max={150} step={1} value={mo.shininess} aria-label="Shininess"
              onChange={(e) => p.onMaterialChange({ shininess: parseFloat(e.target.value) })}
              className="w-24 h-1 accent-cyan-400 shrink-0 touch-pan-y"
            />
            <span className="text-caption text-white/30 w-8 text-right tabular-nums">{mo.shininess}</span>
            <Lock p={p} k={lockKey.shininess()} label="Shininess" />
          </div>
        )}
        {mats.map((mat) => <ColorRow key={matKey(mat)} p={p} m={m} mat={mat} label={pretty(materialLabel(mat))} withSwitch />)}
        {shapes.map((mt) => <ShapeRow key={morphKey(mt)} p={p} m={m} mt={mt} />)}
      </div>
    ) : undefined;
    const skin = s.name === "Skin";
    return (
      <ItemSection
        key={s.name} p={p} m={m} s={s} filter={whole ? "" : filter} extra={extra}
        extraChanged={skin && mo.shininess !== defaultShine} shininess={skin ? defaultShine : undefined}
      />
    );
  });
  return (
    <div className="flex flex-col">
      {rendered}
      {rendered.every((x) => x === null) && <EmptyNote changedOnly={p.changedOnly} filter={filter} />}
    </div>
  );
}

/** Other → More shapes: talking, face-tracking and any shape not placed above. */
export function MoreShapes(props: StudioSettingsProps) {
  const m = useSettingsModel(props);
  if (!m.plan) return null;
  const filter = props.searchFilter.trim().toLowerCase();
  const shapes = m.plan.advanced.filter((mt) => (!props.changedOnly || m.morphChanged(mt)) && matches(`${mt.name} ${mt.meshName}`, filter));
  if (shapes.length === 0) return <p className="py-3 text-caption text-white/40">{props.changedOnly ? "None changed." : "No other shapes."}</p>;
  const scope: ResetScope = { items: [], materials: [], styleControls: [], morphs: m.plan.advanced };
  return (
    <section>
      <SectionHeading action={<SectionReset label="More shapes" changed={m.scopeChanged(scope)} onReset={() => m.resetScope(scope)} />}>More shapes</SectionHeading>
      <div className="flex flex-col gap-0.5">
        {shapes.map((mt) => <ShapeRow key={morphKey(mt)} p={props} m={m} mt={mt} />)}
      </div>
    </section>
  );
}
