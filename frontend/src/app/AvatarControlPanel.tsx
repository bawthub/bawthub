"use client";

import ClipVotesReview from "./avatar/clipReview/ClipVotesReview";
import ColorSwatchInput from "./_components/ColorSwatchInput";
import { type PointerEvent as ReactPointerEvent, type ReactNode, useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  Bone,
  Camera,
  ChevronLeft,
  Shirt,
  User,
  SlidersHorizontal,
  Shapes,
  Check,
  ChevronRight,
  Film,
  Settings,
  Sun,
  Loader2,
  Save,
  Search,
  RotateCcw,
  Trash2,
  Wand2,
  X,
  Aperture,
  Pencil,
} from "lucide-react";
import { useAvatarStore } from "./useAvatarStore";
import { CameraReadoutText } from "./avatar/cameraReadout";
import { onBackButton } from "./nativeShell/backButton";
import type {
  ModelDiscovery,
  MaterialOverrides,
} from "./AvatarViewer";
import type { ModelSettingsPreset } from "./AvatarSettingsPanel";
import { PresetBar } from "./AvatarSettingsPanel";
import { BodySettings, ClothingSettings, MoreShapes } from "./avatar/StudioSettings";
import RetryButton from "./(app)/(dashboard)/tasks/_components/RetryButton";
import type { MorphTargetMappings } from "./avatar/types";
import { fetchBoneMapping } from "./avatar/persistence";
import AnimationTriggersAdmin from "./AnimationTriggersAdmin";
import type { SceneSettings } from "./SceneLighting";
import { DEFAULT_SCENE_SETTINGS } from "./SceneLighting";
import { ENVIRONMENT_PRESETS } from "./avatar/environments";
import { FrameRateRow } from "./avatar/frameRate";
import { Select } from "@/lib/ui";
import { ViewTabs } from "@/lib/ui/ViewTabs";
import type { SelectOption } from "@/lib/ui";

const ENV_OPTIONS: SelectOption[] = ENVIRONMENT_PRESETS.map((p) => ({
  value: p,
  label: p.charAt(0).toUpperCase() + p.slice(1),
}));
const SHADOW_RES_OPTIONS: SelectOption[] = [512, 1024, 2048, 4096].map((s) => ({
  value: String(s),
  label: `${s}×${s}`,
}));
import {
  STANDARD_BONE_GROUPS,
  ALL_STANDARD_BONES,
  VRM_BONE_TO_MIXAMO,
  autoMapBones,
} from "@/lib/boneMapping";
import {
  extractModelBones,
  type ModelBoneData,
  type MorphTargetEntry,
} from "@/lib/modelBoneExtractor";
import { choiceFormat, useDevicePreference } from "@/app/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

// ─── Types ───────────────────────────────────────────────────────────────────

// TASK-3647: Studio has three tabs by what a setting is: Clothing, Body and
// Other. Other lists the camera, pose, lighting, model, extra shapes and debug
// views; those keep their old ids ("animations" is Pose, "scene" is Lighting,
// "bones" is Debug) so saved choices and the debug shortcut still resolve.
type TopTab = "clothing" | "body" | "other";
type OtherView = "camera" | "animations" | "scene" | "model" | "shapes" | "bones";
type PanelTab = TopTab | OtherView;
const OTHER_VIEWS: { id: OtherView; icon: typeof Camera; label: string; hint: string }[] = [
  { id: "camera", icon: Camera, label: "Camera", hint: "Angles, FOV, saved views, photo" },
  { id: "animations", icon: Film, label: "Pose & motion", hint: "Animations, triggers, votes" },
  { id: "scene", icon: Sun, label: "Lighting", hint: "Environment, lights, shadows" },
  { id: "model", icon: Settings, label: "Model", hint: "Rename, delete, model info" },
  { id: "shapes", icon: Shapes, label: "More shapes", hint: "Talking, face tracking, anything not placed above; resets" },
  { id: "bones", icon: Bone, label: "Debug", hint: "Bones, mapping, live readout" },
];
const PANEL_TABS: PanelTab[] = ["clothing", "body", "other", ...OTHER_VIEWS.map((v) => v.id)];
/** The model picker never reopens by itself, nor Debug, which holds the avatar still. */
const PANEL_TAB_FORMAT = choiceFormat<PanelTab>(PANEL_TABS.filter((tab) => tab !== "model" && tab !== "bones"), "clothing");

interface Preset {
  id: string;
  name: string;
  pos: [number, number, number];
  tgt: [number, number, number];
}

const TAB_ICONS: { id: TopTab; icon: typeof Camera; label: string }[] = [
  { id: "clothing", icon: Shirt, label: "Clothing" },
  { id: "body", icon: User, label: "Body" },
  { id: "other", icon: SlidersHorizontal, label: "Other" },
];

// ─── Slider row helper ──────────────────────────────────────────────────────

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-caption text-white/50 w-20 shrink-0 truncate" title={label}>
        {label}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="flex-1 h-1 accent-cyan-400"
      />
      <span className="text-caption text-white/30 w-10 text-right tabular-nums">
        {format ? format(value) : value.toFixed(step < 1 ? 2 : 0)}
      </span>
    </div>
  );
}

// ─── Scene settings tab ─────────────────────────────────────────────────────

function SceneTab({
  settings,
  onChange,
}: {
  settings: SceneSettings;
  onChange: (patch: Partial<SceneSettings>) => void;
}) {
  const updatePos = (
    key: "keyLightPosition" | "fillLightPosition" | "faceLightPosition" | "floorLightPosition" | "rimLightPosition",
    idx: number,
    val: number,
  ) => {
    const pos = [...settings[key]] as [number, number, number];
    pos[idx] = val;
    onChange({ [key]: pos });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Environment */}
      <div>
        <p className="text-caption font-semibold text-white/50 mb-2">Environment</p>
        <Select
          value={settings.environmentPreset}
          onChange={(v) => onChange({ environmentPreset: v })}
          options={ENV_OPTIONS}
          size="sm"
        />
      </div>

      {/* FOV */}
      <div>
        <p className="text-caption font-semibold text-white/50 mb-2">Field of View</p>
        <SliderRow label="FOV" value={settings.fov} min={15} max={120} step={1} onChange={(v) => onChange({ fov: v })} format={(v) => `${v}°`} />
      </div>

      {/* Ambient Light */}
      <div>
        <p className="text-caption font-semibold text-white/50 mb-2">Ambient Light</p>
        <SliderRow label="Intensity" value={settings.ambientIntensity} min={0} max={3} step={0.05} onChange={(v) => onChange({ ambientIntensity: v })} />
      </div>

      {/* Key Light */}
      <div>
        <p className="text-caption font-semibold text-white/50 mb-2">Key Light</p>
        <div className="flex flex-col gap-1.5">
          <SliderRow label="Intensity" value={settings.keyLightIntensity} min={0} max={5} step={0.1} onChange={(v) => onChange({ keyLightIntensity: v })} />
          <div className="flex items-center gap-2">
            <span className="text-caption text-white/50 w-20 shrink-0">Color</span>
            <ColorSwatchInput value={settings.keyLightColor} onChange={(hex) => onChange({ keyLightColor: hex })} title="Light color" />
            <span className="text-caption text-white/30 font-mono">{settings.keyLightColor}</span>
          </div>
          {(["X", "Y", "Z"] as const).map((axis, i) => (
            <SliderRow key={axis} label={`Pos ${axis}`} value={settings.keyLightPosition[i]} min={-10} max={10} step={0.5} onChange={(v) => updatePos("keyLightPosition", i, v)} />
          ))}
          <div className="flex items-center gap-2">
            <span className="text-caption text-white/50 w-20 shrink-0">Shadow</span>
            <button
              onClick={() => onChange({ keyLightShadow: !settings.keyLightShadow })}
              className={`px-2 py-0.5 rounded text-caption font-medium border transition-all ${
                settings.keyLightShadow
                  ? "bg-cyan-500/20 border-cyan-400/50 text-cyan-200"
                  : "bg-black/30 border-white/10 text-white/40"
              }`}
            >
              {settings.keyLightShadow ? "On" : "Off"}
            </button>
          </div>
          {settings.keyLightShadow && (
            <div className="flex items-center gap-2">
              <span className="text-caption text-white/50 w-20 shrink-0">Shadow res</span>
              <Select
                value={String(settings.keyLightShadowMapSize)}
                onChange={(v) => onChange({ keyLightShadowMapSize: parseInt(v) })}
                options={SHADOW_RES_OPTIONS}
                size="sm"
              />
            </div>
          )}
        </div>
      </div>

      {/* Fill Light */}
      <div>
        <p className="text-caption font-semibold text-white/50 mb-2">Fill Light</p>
        <div className="flex flex-col gap-1.5">
          <SliderRow label="Intensity" value={settings.fillLightIntensity} min={0} max={3} step={0.05} onChange={(v) => onChange({ fillLightIntensity: v })} />
          <div className="flex items-center gap-2">
            <span className="text-caption text-white/50 w-20 shrink-0">Color</span>
            <ColorSwatchInput value={settings.fillLightColor} onChange={(hex) => onChange({ fillLightColor: hex })} title="Light color" />
            <span className="text-caption text-white/30 font-mono">{settings.fillLightColor}</span>
          </div>
          {(["X", "Y", "Z"] as const).map((axis, i) => (
            <SliderRow key={axis} label={`Pos ${axis}`} value={settings.fillLightPosition[i]} min={-10} max={10} step={0.5} onChange={(v) => updatePos("fillLightPosition", i, v)} />
          ))}
        </div>
      </div>

      {/* Face Light */}
      <div>
        <p className="text-caption font-semibold text-white/50 mb-2">Face Light</p>
        <div className="flex flex-col gap-1.5">
          <SliderRow label="Intensity" value={settings.faceLightIntensity} min={0} max={5} step={0.1} onChange={(v) => onChange({ faceLightIntensity: v })} />
          <div className="flex items-center gap-2">
            <span className="text-caption text-white/50 w-20 shrink-0">Color</span>
            <ColorSwatchInput value={settings.faceLightColor} onChange={(hex) => onChange({ faceLightColor: hex })} title="Light color" />
            <span className="text-caption text-white/30 font-mono">{settings.faceLightColor}</span>
          </div>
          {(["X", "Y", "Z"] as const).map((axis, i) => (
            <SliderRow key={axis} label={`Pos ${axis}`} value={settings.faceLightPosition[i]} min={-10} max={10} step={0.5} onChange={(v) => updatePos("faceLightPosition", i, v)} />
          ))}
        </div>
      </div>

      {/* Floor Light */}
      <div>
        <p className="text-caption font-semibold text-white/50 mb-2">Floor Light</p>
        <div className="flex flex-col gap-1.5">
          <SliderRow label="Intensity" value={settings.floorLightIntensity} min={0} max={5} step={0.1} onChange={(v) => onChange({ floorLightIntensity: v })} />
          <div className="flex items-center gap-2">
            <span className="text-caption text-white/50 w-20 shrink-0">Color</span>
            <ColorSwatchInput value={settings.floorLightColor} onChange={(hex) => onChange({ floorLightColor: hex })} title="Light color" />
            <span className="text-caption text-white/30 font-mono">{settings.floorLightColor}</span>
          </div>
          {(["X", "Y", "Z"] as const).map((axis, i) => (
            <SliderRow key={axis} label={`Pos ${axis}`} value={settings.floorLightPosition[i]} min={-10} max={10} step={0.5} onChange={(v) => updatePos("floorLightPosition", i, v)} />
          ))}
        </div>
      </div>

      {/* Rim Light */}
      <div>
        <p className="text-caption font-semibold text-white/50 mb-2">Rim Light</p>
        <div className="flex flex-col gap-1.5">
          <SliderRow label="Intensity" value={settings.rimLightIntensity} min={0} max={3} step={0.05} onChange={(v) => onChange({ rimLightIntensity: v })} />
          <div className="flex items-center gap-2">
            <span className="text-caption text-white/50 w-20 shrink-0">Color</span>
            <ColorSwatchInput value={settings.rimLightColor} onChange={(hex) => onChange({ rimLightColor: hex })} title="Light color" />
            <span className="text-caption text-white/30 font-mono">{settings.rimLightColor}</span>
          </div>
          {(["X", "Y", "Z"] as const).map((axis, i) => (
            <SliderRow key={axis} label={`Pos ${axis}`} value={settings.rimLightPosition[i]} min={-10} max={10} step={0.5} onChange={(v) => updatePos("rimLightPosition", i, v)} />
          ))}
          <SliderRow label="Distance" value={settings.rimLightDistance} min={1} max={20} step={0.5} onChange={(v) => onChange({ rimLightDistance: v })} />
        </div>
      </div>

      {/* Reset */}
      <button
        onClick={() => onChange(DEFAULT_SCENE_SETTINGS)}
        className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-caption text-cyan-400/60 hover:text-cyan-400 hover:bg-white/[0.04] border border-dashed border-white/10 hover:border-cyan-400/30 transition"
      >
        <RotateCcw className="h-3 w-3" /> Reset to Defaults
      </button>
    </div>
  );
}

// ─── Bones tab ──────────────────────────────────────────────────────────────

/** Known mouth morph names in priority order */
const MOUTH_MORPH_NAMES = [
  "JawOpen", "jawOpen", "Jaw_Open", "Mouth-Open", "mouthOpen", "Mouth_Open",
  "vrc.v_aa", "AA", "A", "viseme_aa", "viseme_AA",
  "Fcl_MTH_A", "MTH_A", "mouth_a", "\u3042",
];
const MOUTH_PATTERNS = [/jaw.?open/i, /mouth.?open/i, /^vrc\.v_aa$/i, /viseme.*aa/i, /^fcl.*mth.*a$/i];

const BLINK_MORPH_NAMES = [
  "EyeClosed", "Eyes-Blink", "eyesClosed", "Blink",
  "Fcl_EYE_Close", "EYE_Close", "eye_close",
];
const BLINK_PATTERNS = [/blink/i, /eye.?close/i];

function autoDetectMorphs(morphs: MorphTargetEntry[]): MorphTargetMappings {
  const result: MorphTargetMappings = {};
  const lowerMap = new Map(morphs.map((m) => [m.morphName.toLowerCase(), m.key]));

  for (const name of MOUTH_MORPH_NAMES) {
    const key = lowerMap.get(name.toLowerCase());
    if (key) { result.mouthOpen = key; break; }
  }
  if (!result.mouthOpen) {
    for (const m of morphs) {
      if (MOUTH_PATTERNS.some((p) => p.test(m.morphName))) { result.mouthOpen = m.key; break; }
    }
  }

  for (const name of BLINK_MORPH_NAMES) {
    const key = lowerMap.get(name.toLowerCase());
    if (key) { result.blink = key; break; }
  }
  if (!result.blink) {
    for (const m of morphs) {
      if (BLINK_PATTERNS.some((p) => p.test(m.morphName))) { result.blink = m.key; break; }
    }
  }

  return result;
}

function BonesTab({
  modelPath,
  isVrm,
  onMorphTargetOverrideChange,
  onMorphPreview,
  onBoneTest,
}: {
  modelPath: string;
  isVrm: boolean;
  discovery: ModelDiscovery | null;
  onMorphTargetOverrideChange: (mt: { mouthOpen?: string; blink?: string } | null) => void;
  /** Show a morph at 1.0 on the live avatar without persisting it */
  onMorphPreview: (key: string, active: boolean) => void;
  /** Temporarily rotate a bone on the live avatar to preview it */
  onBoneTest: (boneName: string, active: boolean) => void;
}) {
  const [boneData, setBoneData] = useState<ModelBoneData | null>(null);
  const [loading, setLoading] = useState(!!modelPath);
  const [boneMapping, setBoneMapping] = useState<Record<string, string>>({});
  const [morphTargets, setMorphTargets] = useState<MorphTargetMappings>({});
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [testingBone, setTestingBone] = useState<string | null>(null);
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const [loadTry, setLoadTry] = useState(0);

  // Load bone data + saved mapping. The tab is keyed by model, so a new model starts fresh.
  useEffect(() => {
    if (!modelPath) return;
    let cancelled = false;

    (async () => {
      try {
        const [savedRes, extracted] = await Promise.all([
          fetchBoneMapping(modelPath).catch((err: unknown) => {
            console.error("Couldn't load the saved bone mapping:", err);
            throw new Error("Couldn't load this avatar's saved bone mapping.");
          }),
          extractModelBones(modelPath),
        ]);
        if (cancelled) return;
        setBoneData(extracted);

        // Bone mapping
        if (extracted.vrmHumanoidMapping) {
          const vrmMap: Record<string, string> = {};
          for (const [vrmBone, nodeName] of Object.entries(extracted.vrmHumanoidMapping)) {
            const mixamoName = VRM_BONE_TO_MIXAMO[vrmBone];
            if (mixamoName) vrmMap[mixamoName] = nodeName;
          }
          setBoneMapping(vrmMap);
        } else if (savedRes?.mapping && Object.keys(savedRes.mapping).length > 0) {
          setBoneMapping(savedRes.mapping);
        } else {
          setBoneMapping(autoMapBones(new Set(extracted.allBoneNames)));
        }

        // Morph targets
        if (savedRes?.morphTargets) {
          setMorphTargets(savedRes.morphTargets);
          setSaved(true);
        } else {
          setMorphTargets(autoDetectMorphs(extracted.allMorphTargets));
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [modelPath, loadTry]);

  const handleSave = async () => {
    if (!boneData) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/avatar/bone-mapping", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modelPath,
          rigType: boneData.rigType,
          mapping: boneMapping,
          allBoneNames: boneData.allBoneNames,
          morphTargets,
        }),
      });
      if (!res.ok) throw new Error("Save failed");
      setSaved(true);
      setDirty(false);
      // Propagate to viewer so it uses the new morph targets immediately
      onMorphTargetOverrideChange(morphTargets);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const handleAutoDetect = () => {
    if (!boneData) return;
    setMorphTargets(autoDetectMorphs(boneData.allMorphTargets));
    if (!isVrm) {
      setBoneMapping(autoMapBones(new Set(boneData.allBoneNames)));
    }
    setDirty(true);
  };

  const handleBoneChange = (mixamoName: string, modelBone: string | undefined) => {
    setBoneMapping((prev) => {
      const next = { ...prev };
      if (modelBone) next[mixamoName] = modelBone;
      else delete next[mixamoName];
      return next;
    });
    setDirty(true);
  };

  // Preview: toggle a morph to 1.0 on the live avatar
  const togglePreview = useCallback((key: string | undefined) => {
    if (!key) return;
    // Stop any active bone test
    if (testingBone) {
      onBoneTest(testingBone, false);
      setTestingBone(null);
    }
    if (previewKey === key) {
      onMorphPreview(key, false);
      setPreviewKey(null);
    } else {
      if (previewKey) onMorphPreview(previewKey, false);
      onMorphPreview(key, true);
      setPreviewKey(key);
    }
  }, [previewKey, testingBone, onMorphPreview, onBoneTest]);

  // Clean up preview morph/bone when leaving the tab or changing model
  useEffect(() => {
    return () => {
      if (previewKey) onMorphPreview(previewKey, false);
      if (testingBone) onBoneTest(testingBone, false);
    };
  }, [previewKey, testingBone, onMorphPreview, onBoneTest]);

  const testingBoneRef = useRef<string | null>(null);
  const toggleBoneTest = useCallback((boneName: string | undefined) => {
    if (!boneName) return;
    if (previewKey) {
      onMorphPreview(previewKey, false);
      setPreviewKey(null);
    }
    const prev = testingBoneRef.current;
    if (prev === boneName) {
      // Toggle off
      onBoneTest(boneName, false);
      testingBoneRef.current = null;
      setTestingBone(null);
    } else {
      // Stop current first
      if (prev) onBoneTest(prev, false);
      testingBoneRef.current = null;
      setTestingBone(null);
      // Start new after a frame so BoneTestEffect processes the stop
      requestAnimationFrame(() => {
        onBoneTest(boneName, true);
        testingBoneRef.current = boneName;
        setTestingBone(boneName);
      });
    }
  }, [previewKey, onBoneTest, onMorphPreview]);

  const handleMorphChange = (field: keyof MorphTargetMappings, value: string | undefined) => {
    setMorphTargets((prev) => {
      const next = { ...prev };
      if (value) next[field] = value;
      else delete next[field];
      return next;
    });
    setDirty(true);
  };

  const mappedCount = Object.keys(boneMapping).length;

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-8 text-white/40">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span className="text-caption">Loading bones…</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div className="rounded-lg border border-red-400/20 bg-red-950/40 px-2 py-1.5 text-caption text-red-200 flex items-center justify-between">
          <span>{error}</span>
          {boneData
            ? <button onClick={() => setError(null)}><X className="h-3 w-3" /></button>
            : <RetryButton label="Retry loading the bones" onRetry={() => {
                setLoading(true);
                setError(null);
                setLoadTry((n) => n + 1);
              }} />}
        </div>
      )}

      {/* Bone mapping */}
      {boneData && (
        <div>
          <p className="text-caption font-semibold text-white/50 mb-2">Bone Mapping</p>
          <div className="space-y-1 text-caption text-white/40 font-mono mb-2">
            <p>
              <span className="text-white/60">{boneData.allBoneNames.length}</span> bones ·{" "}
              <span className="text-white/60">{mappedCount}</span>/{ALL_STANDARD_BONES.length} mapped
              {" · "}
              <span className={`px-1 py-0.5 rounded text-caption ${
                boneData.rigType === "unknown" ? "bg-white/10 text-white/50" : "bg-cyan-500/15 text-cyan-300"
              }`}>
                {boneData.rigType}
              </span>
              {isVrm && <span className="ml-1 text-violet-300/60">VRM</span>}
            </p>
          </div>

          {/* Bone groups — collapsible */}
          <div className="space-y-0.5">
            {STANDARD_BONE_GROUPS.map((group) => {
              const groupMapped = group.bones.filter((b) => boneMapping[b.mixamoName]).length;
              const isExpanded = expandedGroup === group.label;

              return (
                <div key={group.label}>
                  <button
                    onClick={() => setExpandedGroup(isExpanded ? null : group.label)}
                    className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-white/5 transition"
                  >
                    <ChevronRight className={`h-3 w-3 text-white/30 transition-transform ${isExpanded ? "rotate-90" : ""}`} />
                    <span className="text-caption text-white/60 flex-1">{group.label}</span>
                    <span className={`text-caption font-mono ${
                      groupMapped === group.bones.length ? "text-emerald-400" : groupMapped > 0 ? "text-amber-400" : "text-white/20"
                    }`}>
                      {groupMapped}/{group.bones.length}
                    </span>
                  </button>

                  {isExpanded && (
                    <div className="ml-2 mt-0.5 mb-1 space-y-0.5">
                      {group.bones.map((bone) => {
                        const mapped = boneMapping[bone.mixamoName];
                        return (
                          <div key={bone.mixamoName} className="flex items-center gap-1">
                            <BonePicker
                              label={bone.mixamoName}
                              required={bone.required}
                              value={mapped}
                              allBones={boneData.allBoneNames}
                              onChange={(v) => handleBoneChange(bone.mixamoName, v)}
                              testing={testingBone === mapped}
                              onToggleTest={() => toggleBoneTest(mapped)}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Morph target mapping */}
      {boneData && boneData.allMorphTargets.length > 0 && (
        <div className="border-t border-white/10 pt-3">
          <p className="text-caption font-semibold text-white/50 mb-2">Lip Sync & Blink</p>

          {boneData.vrmExpressions && boneData.vrmExpressions.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1">
              {boneData.vrmExpressions.filter((e) => ["aa", "blink", "happy", "angry", "sad", "relaxed", "surprised"].includes(e)).map((e) => (
                <span
                  key={e}
                  className={`rounded px-1 py-0.5 text-caption font-mono ${
                    e === "aa" || e === "blink"
                      ? "bg-emerald-500/15 text-emerald-300 border border-emerald-400/20"
                      : "bg-white/5 text-white/40 border border-white/10"
                  }`}
                >
                  {e}
                </span>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <MorphPicker
              label="Mouth open"
              value={morphTargets.mouthOpen}
              allMorphs={boneData.allMorphTargets}
              onChange={(v) => handleMorphChange("mouthOpen", v)}
              previewing={previewKey === morphTargets.mouthOpen}
              onTogglePreview={() => togglePreview(morphTargets.mouthOpen)}
            />
            <MorphPicker
              label="Blink"
              value={morphTargets.blink}
              allMorphs={boneData.allMorphTargets}
              onChange={(v) => handleMorphChange("blink", v)}
              previewing={previewKey === morphTargets.blink}
              onTogglePreview={() => togglePreview(morphTargets.blink)}
            />
          </div>

          <div className="flex gap-1.5 mt-3">
            <button
              onClick={handleAutoDetect}
              className="flex items-center gap-1 px-2 py-1 rounded-lg text-caption text-white/50 border border-white/10 hover:bg-white/5 transition"
            >
              <Wand2 className="h-3 w-3" /> Auto
            </button>
            <button
              onClick={handleSave}
              disabled={saving || !dirty}
              className="flex items-center gap-1 px-2 py-1 rounded-lg text-caption font-medium border transition disabled:opacity-30 bg-emerald-500/10 border-emerald-400/20 text-emerald-200 hover:bg-emerald-500/20"
            >
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              Save
            </button>
            {saved && !dirty && (
              <span className="flex items-center gap-1 text-caption text-emerald-300/60">
                <Check className="h-3 w-3" /> Saved
              </span>
            )}
          </div>
        </div>
      )}

      {boneData && boneData.allMorphTargets.length === 0 && (
        <div className="border-t border-white/10 pt-3">
          <p className="text-caption text-white/30">No morph targets in this model.</p>
        </div>
      )}

      {!boneData && !loading && (
        <p className="text-caption text-white/30 text-center py-4">Load a model to inspect bones.</p>
      )}
    </div>
  );
}

/** Searchable bone picker with TEST toggle */
function BonePicker({
  label,
  required,
  value,
  allBones,
  onChange,
  testing,
  onToggleTest,
}: {
  label: string;
  required: boolean;
  value: string | undefined;
  allBones: string[];
  onChange: (v: string | undefined) => void;
  testing: boolean;
  onToggleTest: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [dropPos, setDropPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 200 });

  const filtered = useMemo(() => {
    const lower = search.toLowerCase();
    const unique = [...new Set(allBones)];
    const list = search ? unique.filter((n) => n.toLowerCase().includes(lower)) : unique;
    return list.slice(0, 30);
  }, [search, allBones]);

  // Position dropdown using fixed positioning to escape overflow:hidden
  useEffect(() => {
    if (!open || !btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    setDropPos({ top: rect.bottom + 2, left: rect.left, width: Math.max(rect.width, 180) });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (
        ref.current && !ref.current.contains(e.target as Node) &&
        dropdownRef.current && !dropdownRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
        setSearch("");
      }
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);

  return (
    <div ref={ref} className="relative flex items-center gap-1 w-full">
      <span className={`text-caption w-20 shrink-0 truncate font-mono ${required ? "text-white/60" : "text-white/35"}`} title={label}>
        {label}
      </span>
      <button
        ref={btnRef}
        onClick={() => setOpen(!open)}
        className={`flex-1 min-w-0 text-left px-1 py-0.5 rounded border text-caption font-mono truncate transition ${
          value ? "border-white/10 bg-black/30 text-white/60" : "border-white/7 bg-black/20 text-white/20"
        }`}
      >
        {value ?? "—"}
      </button>
      {value && (
        <button
          onClick={onToggleTest}
          title={testing ? "Stop" : "Wiggle this bone"}
          className={`rounded px-1 py-0.5 text-caption font-bold shrink-0 transition ${
            testing ? "bg-amber-500/20 text-amber-200" : "text-white/20 hover:text-white/50 hover:bg-white/5"
          }`}
        >
          {testing ? "ON" : "TEST"}
        </button>
      )}
      {value ? (
        <Check className="h-2.5 w-2.5 text-emerald-400 shrink-0" />
      ) : required ? (
        <X className="h-2.5 w-2.5 text-red-400/50 shrink-0" />
      ) : (
        <span className="w-2.5 shrink-0" />
      )}
      {open && (
        <div
          ref={dropdownRef}
          className="fixed z-[100] rounded-lg border border-white/15 bg-gray-900 shadow-xl max-h-44 flex flex-col"
          style={{ top: dropPos.top, left: dropPos.left, width: dropPos.width }}
        >
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search bones…"
            autoFocus
            className="w-full px-2 py-1 text-caption bg-transparent border-b border-white/10 text-white placeholder-white/25 focus:outline-none"
          />
          <div className="overflow-y-auto flex-1">
            <button
              onClick={() => { onChange(undefined); setOpen(false); setSearch(""); }}
              className="w-full px-2 py-1 text-left text-caption text-red-300/60 hover:bg-red-500/10 transition"
            >
              Clear
            </button>
            {filtered.map((n) => (
              <button
                key={n}
                onClick={() => { onChange(n); setOpen(false); setSearch(""); }}
                className={`w-full px-2 py-1 text-left text-caption font-mono truncate transition hover:bg-white/10 ${
                  n === value ? "text-emerald-300 bg-emerald-500/10" : "text-white/60"
                }`}
              >
                {n}
              </button>
            ))}
            {filtered.length === 0 && <p className="px-2 py-2 text-caption text-white/25">No matches</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Compact morph target picker for the panel */
function MorphPicker({
  label,
  value,
  allMorphs,
  onChange,
  previewing,
  onTogglePreview,
}: {
  label: string;
  value: string | undefined;
  allMorphs: MorphTargetEntry[];
  onChange: (v: string | undefined) => void;
  previewing?: boolean;
  onTogglePreview?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const lower = search.toLowerCase();
    const list = search
      ? allMorphs.filter((m) => m.key.toLowerCase().includes(lower))
      : allMorphs;
    return list.slice(0, 25);
  }, [search, allMorphs]);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) { setOpen(false); setSearch(""); }
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);

  const current = allMorphs.find((m) => m.key === value);

  return (
    <div ref={ref} className="relative">
      <div className="flex items-center gap-1.5">
        <span className="text-caption text-white/40 w-16 shrink-0">{label}</span>
        <button
          onClick={() => setOpen(!open)}
          className={`flex-1 text-left px-2 py-1 rounded-md text-caption font-mono truncate border transition ${
            value
              ? "border-emerald-400/20 bg-emerald-500/5 text-emerald-300"
              : "border-white/10 bg-black/30 text-white/30"
          }`}
        >
          {current?.morphName ?? "not set"}
        </button>
        {value && onTogglePreview && (
          <button
            onClick={onTogglePreview}
            title={previewing ? "Stop preview" : "Preview on avatar"}
            className={`rounded p-0.5 transition ${
              previewing
                ? "bg-amber-500/20 text-amber-200"
                : "text-white/20 hover:text-white/50"
            }`}
          >
            <span className="text-caption font-bold">{previewing ? "ON" : "TEST"}</span>
          </button>
        )}
        {value && (
          <button
            onClick={() => onChange(undefined)}
            className="text-white/20 hover:text-white/50 transition"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
      {open && (
        <div className="absolute left-16 right-0 top-full z-50 mt-1 rounded-lg border border-white/15 bg-gray-900 shadow-xl max-h-40 flex flex-col">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search…"
            autoFocus
            className="w-full px-2 py-1 text-caption bg-transparent border-b border-white/10 text-white placeholder-white/25 focus:outline-none"
          />
          <div className="overflow-y-auto flex-1">
            {filtered.map((m) => (
              <button
                key={m.key}
                onClick={() => { onChange(m.key); setOpen(false); setSearch(""); }}
                className={`w-full px-2 py-1 text-left text-caption font-mono truncate transition hover:bg-white/10 ${
                  m.key === value ? "text-emerald-300 bg-emerald-500/10" : "text-white/60"
                }`}
              >
                <span className="text-white/25">{m.meshName}::</span>{m.morphName}
              </button>
            ))}
            {filtered.length === 0 && <p className="px-2 py-2 text-caption text-white/25">No matches</p>}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Main Panel ─────────────────────────────────────────────────────────────

export default function AvatarControlPanel({
  show,
  side,
  onClose,
  // Camera
  presets,
  activePreset,
  onPresetSelect,
  cameraPresets,
  onSaveCameraPreset,
  onDeleteCameraPreset,
  hasCameraView,
  // Animations
  availableClips,
  activeClipName,
  onClipSelect,
  savedClipNames,
  onEditSaved,
  onDeleteSaved,
  // Model settings
  discovery,
  meshVisibility,
  defaultMeshVisibility,
  onMeshToggle,
  onResetMeshes,
  morphOverrides,
  onMorphChange,
  onMorphPreview,
  onResetMorphs,
  materialOverrides,
  onMaterialChange,
  onResetMaterials,
  styleLocks,
  onToggleStyleLock,
  isVrm,
  armSpaceOffset,
  onArmSpaceChange,
  modelPresets,
  activeModelPresetId,
  presetModified,
  onLoadPreset,
  onSavePreset,
  onSaveNewPreset,
  onDeletePreset,
  onRenamePreset,
  // Scene
  sceneSettings,
  onSceneSettingsChange,
  // Bones
  modelPath,
  onMorphTargetOverrideChange,
  onBoneTest,
  onBonesTabChange,
  onModelDeleted,
  // Chat
  debugReadout,
  onSnap,
  showFrame,
  onToggleFrame,
}: {
  show: boolean;
  /** Beside the model (floating panel); else a bottom sheet (useStudioSide). */
  side: boolean;
  onClose: () => void;
  // Camera
  presets: Preset[];
  activePreset: Preset;
  onPresetSelect: (preset: Preset) => void;
  cameraPresets: Preset[];
  onSaveCameraPreset: (name: string) => void;
  onDeleteCameraPreset: (id: string) => void;
  hasCameraView: boolean;
  // Animations
  availableClips: string[];
  activeClipName: string | null;
  onClipSelect: (name: string | null) => void;
  /** TASK-3664: names in availableClips that are the user's saved pose animations. */
  savedClipNames?: ReadonlySet<string>;
  onEditSaved?: (name: string) => void;
  onDeleteSaved?: (name: string) => void;
  // Model settings
  discovery: ModelDiscovery | null;
  meshVisibility: Record<string, boolean>;
  /** The model's own show/hide state, for "Changed only" */
  defaultMeshVisibility?: Record<string, boolean>;
  onMeshToggle: (name: string, visible: boolean) => void;
  onResetMeshes: () => void;
  morphOverrides: Record<string, number>;
  onMorphChange: (key: string, value: number) => void;
  onMorphPreview: (key: string, active: boolean) => void;
  onResetMorphs: () => void;
  materialOverrides: MaterialOverrides;
  onMaterialChange: (overrides: Partial<MaterialOverrides>) => void;
  onResetMaterials: () => void;
  styleLocks?: ReadonlySet<string>;
  onToggleStyleLock?: (key: string) => void;
  isVrm: boolean;
  armSpaceOffset: number;
  onArmSpaceChange: (v: number) => void;
  modelPresets: ModelSettingsPreset[];
  activeModelPresetId: string | null;
  presetModified: boolean;
  onLoadPreset: (preset: ModelSettingsPreset) => void;
  onSavePreset: (id: string) => void;
  onSaveNewPreset: (name: string) => void;
  onDeletePreset: (id: string) => void;
  onRenamePreset: (id: string, name: string, description: string) => void;
  // Scene
  sceneSettings: SceneSettings;
  onSceneSettingsChange: (patch: Partial<SceneSettings>) => void;
  // Bones
  modelPath: string;
  onMorphTargetOverrideChange: (mt: { mouthOpen?: string; blink?: string } | null) => void;
  onBoneTest: (boneName: string, active: boolean) => void;
  onBonesTabChange?: (active: boolean) => void;
  onModelDeleted?: (modelPath: string) => void;
  // Chat
  /** Live viewer readout shown at the top of the Debug tab. */
  debugReadout?: ReactNode;
  // Info tab
  onSnap?: () => Promise<string | null>;
  showFrame?: boolean;
  onToggleFrame?: () => void;
}) {
  const [activeTab, setActiveTab] = useDevicePreference(DEVICE_PREF_KEYS.avatarPanelTab, PANEL_TAB_FORMAT);
  const topTab: TopTab = activeTab === "clothing" || activeTab === "body" ? activeTab : "other";
  const [changedOnly, setChangedOnly] = useState(false);
  const [animationMode, setAnimationMode] = useState<"play" | "triggers" | "votes">("play");
  const [searchFilter, setSearchFilter] = useState("");
  const [newCamName, setNewCamName] = useState("");
  // Info tab — rename + snap state
  const { renameModel, deleteModel, availableModels } = useAvatarStore();
  const [renameEditing, setRenameEditing] = useState(false);
  const [renameName, setRenameName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [deletingModel, setDeletingModel] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [snapping, setSnapping] = useState(false);
  const [snapPhotoUrl, setSnapPhotoUrl] = useState<string | null>(null);
  const [snapError, setSnapError] = useState(false);
  const [photoLoadFailed, setPhotoLoadFailed] = useState(false);

  // ─── Mobile bottom-sheet drag (snap points) ────────────────────────────────
  // Turns the (formerly decorative) grab handle into a real draggable sheet:
  // peek → half → full, flick-to-snap, drag-down-past-peek to close. Gated on
  // isMobile so the inline height only applies below lg; the desktop left-rail
  // layout (side panel) stays byte-identical.
  // TASK-3645: side panel vs sheet follows whether the model fits beside it.
  const isMobile = !side;

  const [sheetH, setSheetH] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startY: number; startH: number; curH: number; max: number; lastY: number; lastT: number; v: number } | null>(null);

  // Snap targets in px (relative to the current viewport). `full`/`max` stop just
  // below the top chrome (app nav + toolbar row) so the grab handle never rides
  // up behind it; the sheet sits above the composer bar, whose live height is in
  // --avatar-composer-h. peek ≈ handle + tab strip + panel header.
  const snapsPx = useCallback(() => {
    const vh = window.innerHeight;
    // The Studio sheet sits at the bottom edge, over the composer (TASK-3135).
    const TOP_CHROME = 112; // app nav (~56) + toolbar row (~48) + gap
    const max = Math.max(240, vh - TOP_CHROME);
    return { full: max, half: Math.round(vh * 0.5), peek: 132, max };
  }, []);

  // Init to half on open; clear on close so a reopen starts at half (not the
  // last dragged height). Mobile-only — desktop leaves sheetH null (unused).
  useEffect(() => {
    if (!isMobile) return;
    const frame = requestAnimationFrame(() => {
      setSheetH((h) => (show ? (h ?? snapsPx().half) : null));
    });
    return () => cancelAnimationFrame(frame);
  }, [show, isMobile, snapsPx]);

  const snapNearest = useCallback((h: number, velocity: number) => {
    const { full, half, peek } = snapsPx();
    // Drag well below peek (and not mid fast-flick-up) → dismiss the sheet.
    if (h < peek * 0.6 && velocity >= -0.5) { onClose(); return; }
    let target: number;
    if (velocity < -0.5) target = full;                       // fast flick up
    else if (velocity > 0.5) target = h > half ? half : peek; // fast flick down
    else target = [peek, half, full].reduce((a, b) => (Math.abs(b - h) < Math.abs(a - h) ? b : a));
    setSheetH(target);
  }, [snapsPx, onClose]);

  const onHandleDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isMobile) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { half, max } = snapsPx();
    const startH = sheetH ?? half;
    dragRef.current = { startY: e.clientY, startH, curH: startH, max, lastY: e.clientY, lastT: e.timeStamp, v: 0 };
    setDragging(true);
  }, [isMobile, sheetH, snapsPx]);

  const onHandleMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const next = Math.max(72, Math.min(d.max, d.startH + (d.startY - e.clientY)));
    const dt = e.timeStamp - d.lastT;
    if (dt > 0) d.v = (e.clientY - d.lastY) / dt; // px/ms, positive = downward
    d.lastY = e.clientY;
    d.lastT = e.timeStamp;
    d.curH = next;
    setSheetH(next);
  }, []);

  const onHandleUp = useCallback(() => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (d) snapNearest(d.curH, d.v);
  }, [snapNearest]);

  // Reset snap state when model changes. Diff during render so the synchronous
  // state writes don't trip react-hooks/set-state-in-effect.
  const [prevModelPath, setPrevModelPath] = useState(modelPath);
  if (prevModelPath !== modelPath) {
    setPrevModelPath(modelPath);
    setSnapPhotoUrl(null);
    setSnapError(false);
    setPhotoLoadFailed(false);
    setDeleteError(null);
  }

  // Reset load-failed when a new snap URL arrives. Same prev-state pattern.
  const [prevSnapPhotoUrl, setPrevSnapPhotoUrl] = useState(snapPhotoUrl);
  if (prevSnapPhotoUrl !== snapPhotoUrl) {
    setPrevSnapPhotoUrl(snapPhotoUrl);
    if (snapPhotoUrl) setPhotoLoadFailed(false);
  }

  // Derive photo URL for current model deterministically
  const currentPhotoUrl = (() => {
    const rel = modelPath.replace(/^\/models\//, "");
    const noExt = rel.replace(/\.[^/.]+$/, "");
    return `/model-photos/${noExt.replace(/\//g, "__")}.jpg`;
  })();

  // Use the store's name (which reflects any custom name override), fall back to path-derived
  const modelDisplayName =
    availableModels.find((m) => m.path === modelPath)?.name ??
    modelPath.replace(/^\/models\//, "").replace(/\.[^/.]+$/, "");

  const handleRenameConfirm = async () => {
    if (!renameName.trim() || renaming) return;
    setRenaming(true);
    const result = await renameModel(modelPath, renameName.trim());
    setRenaming(false);
    if (result) {
      setRenameEditing(false);
      setRenameName("");
    }
  };

  const handleSnap = async () => {
    if (!onSnap || snapping) return;
    setSnapping(true);
    setSnapError(false);
    const url = await onSnap();
    setSnapping(false);
    if (url) {
      setSnapPhotoUrl(`${url}?t=${Date.now()}`);
    } else {
      setSnapError(true);
    }
  };

  const handleDeleteModel = async () => {
    if (deletingModel || availableModels.length <= 1) return;
    const confirmed = window.confirm(`Delete avatar "${modelDisplayName}"? This removes the model file and its saved avatar metadata.`);
    if (!confirmed) return;

    setDeletingModel(true);
    setDeleteError(null);
    const deleted = await deleteModel(modelPath);
    setDeletingModel(false);

    if (!deleted) {
      setDeleteError("Delete failed — try again.");
      return;
    }

    onModelDeleted?.(modelPath);
  };

  // TASK-3248: the open sheet closes on Escape, the phone's Back and (phone
  // sheet only) a tap outside it. The desktop panel stays open while you work
  // the model. The header's Studio button toggles on its own, so skip it here.
  const sheetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!show) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    const onDown = (e: PointerEvent) => {
      if (!isMobile) return;
      const t = e.target as Element | null;
      if (!t || sheetRef.current?.contains(t) || t.closest?.('[aria-label="Studio"]') || t.closest?.("[data-color-popover]")) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    const offBack = onBackButton(onClose);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
      offBack();
    };
  }, [show, isMobile, onClose]);

  // Ctrl/Cmd+Shift+D on the avatar page opens Studio on Debug.
  useEffect(() => {
    const onDebug = () => setActiveTab("bones");
    window.addEventListener("bawthub:avatar-studio-debug", onDebug);
    return () => window.removeEventListener("bawthub:avatar-studio-debug", onDebug);
  }, [setActiveTab]);

  // Debug holds the avatar still, so it only counts while Studio is open.
  const bonesOpen = show && activeTab === "bones";
  useEffect(() => {
    onBonesTabChange?.(bonesOpen);
  }, [bonesOpen, onBonesTabChange]);
  // Mount the Bones tab (and its bone-mapping fetch) on first visit, then keep
  // it mounted so unsaved mapping edits survive tab switches.
  const [bonesVisited, setBonesVisited] = useState(bonesOpen);
  if (bonesOpen && !bonesVisited) setBonesVisited(true);

  return (
    <>
      <div
        data-avatar-panel=""
        ref={sheetRef}
        style={{
          height: isMobile && sheetH != null ? `${sheetH}px` : undefined,
          transition: dragging ? "none" : undefined,
        }}
        // TASK-3135 Studio: a bottom sheet on phones (covers the composer like
        // the mockup), a floating panel at the top right on desktop.
        // Closed, the sheet is translated below the page and also invisible:
        // when the page is shorter than the screen (Fold in a call), the
        // translated sheet would otherwise show under it, already "closed",
        // so its X did nothing (TASK-3248). Visibility transitions with the
        // slide, so it still animates out.
        // The sheet (phone) and panel (desktop) end at the bot rail so the
        // rail can't cover the X, values or Reset.
        className={`absolute z-50 flex flex-col transition-[transform,height,opacity,visibility] duration-200 ease-out pointer-events-none ${
          side
            ? "right-[calc(var(--app-bot-rail-width,0px)+0.75rem)] top-[calc(var(--app-nav-cover,var(--app-nav-height,56px))+var(--event-row-offset,0px)+var(--ops-strip-offset,0px)+52px)] max-h-[calc(100%-var(--app-nav-cover,var(--app-nav-height,56px))-var(--event-row-offset,0px)-var(--ops-strip-offset,0px)-64px-var(--avatar-composer-h,0px))] w-[22rem]"
            : "left-0 right-[var(--app-bot-rail-width,0px)] bottom-0 h-[70dvh]"
        } ${
          show
            ? (side ? "opacity-100" : "translate-y-0")
            : (side ? "invisible opacity-0" : "translate-y-full invisible")
        }`}
      >
        {/* Grab handle — drag to resize between peek/half/full; drag down past
            peek to dismiss. touch-none so the gesture never scrolls the page. */}
        <div
          className={`pointer-events-auto flex justify-center py-2.5 ${side ? "hidden" : ""} touch-none cursor-grab active:cursor-grabbing`}
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onPointerCancel={onHandleUp}
          role="separator"
          aria-label="Drag to resize panel"
        >
          <div className={`h-1.5 w-10 rounded-full transition-colors ${dragging ? "bg-white/60" : "bg-white/25"}`} />
        </div>

        {/* Content panel */}
        <div
          className={`pointer-events-auto min-h-0 w-full flex-1 flex flex-col rounded-t-2xl border border-white/15 bg-slate-950/95 backdrop-blur-xl shadow-2xl shadow-black/50 ${side ? "rounded-2xl" : ""}`}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5 shrink-0">
          <h3 className="text-body font-semibold text-white/85">Studio</h3>

          <button
            onClick={onClose}
            aria-label="Close Studio"
            className="text-white/40 hover:text-white/80 transition ml-auto"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {/* Tab strip */}
        <div className="shrink-0 border-b border-white/10 px-2 py-1.5">
          <ViewTabs
            label="Studio sections"
            idBase="avatar-studio"
            panel={false}
            items={TAB_ICONS.map(({ id, icon: Icon, label }) => ({ key: id, label, icon: <Icon className="h-4 w-4 shrink-0" /> }))}
            value={topTab}
            onChange={(id) => setActiveTab(id)}
          />
        </div>

        {/* Other: the open view's name, with a way back to the list */}
        {topTab === "other" && activeTab !== "other" && (
          <button
            onClick={() => setActiveTab("other")}
            className="flex shrink-0 items-center gap-1 px-3 min-h-9 pointer-coarse:min-h-11 text-caption text-white/60 hover:text-white/90 border-b border-white/[0.06]"
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Other
            <span className="text-white/30">/</span>
            <span className="text-white/85">{OTHER_VIEWS.find((v) => v.id === activeTab)?.label}</span>
          </button>
        )}

        {/* Search, plus "Changed only" where settings have defaults */}
        {(activeTab === "clothing" || activeTab === "body" || activeTab === "shapes" || activeTab === "animations") && (
          <div className="shrink-0 flex items-center gap-2 px-3 pt-2 pb-1">
            <div className="relative flex-1 min-w-0">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-white/30" />
              <input
                type="text"
                placeholder="Search…"
                aria-label="Search settings"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 min-h-8 bg-black/30 border border-white/10 rounded-lg text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
              />
            </div>
            {activeTab !== "animations" && (
              <button
                role="switch"
                aria-checked={changedOnly}
                onClick={() => setChangedOnly((v) => !v)}
                title="Show only settings changed from the model's defaults"
                className={`flex items-center gap-1.5 shrink-0 rounded-full border px-2.5 min-h-8 pointer-coarse:min-h-11 text-caption whitespace-nowrap transition ${
                  changedOnly ? "border-cyan-400 bg-cyan-400/10 text-cyan-200" : "border-white/15 text-white/60 hover:text-white/85"
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${changedOnly ? "bg-cyan-400" : "bg-white/30"}`} />
                Changed only
              </button>
            )}
          </div>
        )}

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto p-3">
          {/* ── Clothing: outfits, then one card per piece ── */}
          {activeTab === "clothing" && (
            <ClothingSettings
                discovery={discovery}
                meshVisibility={meshVisibility}
                defaultMeshVisibility={defaultMeshVisibility}
                morphOverrides={morphOverrides}
                materialOverrides={materialOverrides}
                onMeshToggle={onMeshToggle}
                onMorphChange={onMorphChange}
                onMaterialChange={onMaterialChange}
                locks={styleLocks}
                onToggleLock={onToggleStyleLock}
                searchFilter={searchFilter}
                changedOnly={changedOnly}
                outfits={
                  <section>
                    <div className="flex items-center justify-between pb-1 px-0.5">
                      <span className="text-caption font-semibold uppercase tracking-wider text-white/45">Outfits</span>
                    </div>
                    <PresetBar
                      presets={modelPresets}
                      activePresetId={activeModelPresetId}
                      modified={presetModified}
                      onLoad={onLoadPreset}
                      onSave={onSavePreset}
                      onSaveNew={onSaveNewPreset}
                      onDelete={onDeletePreset}
                      onRename={onRenamePreset}
                    />
                  </section>
                }
            />
          )}

          {/* ── Body ── */}
          {activeTab === "body" && (
            <BodySettings
                discovery={discovery}
                meshVisibility={meshVisibility}
                defaultMeshVisibility={defaultMeshVisibility}
                morphOverrides={morphOverrides}
                materialOverrides={materialOverrides}
                onMeshToggle={onMeshToggle}
                onMorphChange={onMorphChange}
                onMaterialChange={onMaterialChange}
                locks={styleLocks}
                onToggleLock={onToggleStyleLock}
                searchFilter={searchFilter}
                changedOnly={changedOnly}
            />
          )}

          {/* ── Other: list of the remaining views ── */}
          {activeTab === "other" && (
            <div className="flex flex-col gap-1.5">
              {OTHER_VIEWS.map(({ id, icon: Icon, label, hint }) => (
                <button
                  key={id}
                  onClick={() => setActiveTab(id)}
                  className="flex items-center gap-3 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 min-h-12 text-left hover:bg-white/[0.05]"
                >
                  <Icon className="h-4 w-4 shrink-0 text-white/50" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-caption text-white/85">{label}</span>
                    <span className="block truncate text-caption text-white/40">{hint}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-white/30" />
                </button>
              ))}
              <FrameRateRow />
            </div>
          )}

          {/* ── Other → More shapes, and the whole-look resets ── */}
          {activeTab === "shapes" && (
            <div className="flex flex-col gap-4">
              <MoreShapes
                discovery={discovery}
                meshVisibility={meshVisibility}
                defaultMeshVisibility={defaultMeshVisibility}
                morphOverrides={morphOverrides}
                materialOverrides={materialOverrides}
                onMeshToggle={onMeshToggle}
                onMorphChange={onMorphChange}
                onMaterialChange={onMaterialChange}
                locks={styleLocks}
                onToggleLock={onToggleStyleLock}
                searchFilter={searchFilter}
                changedOnly={changedOnly}
              />
              <div className="border-t border-white/10 pt-3 flex flex-col gap-1.5">
                <p className="text-caption font-semibold text-white/50">Reset the whole look (locked settings stay)</p>
                {([
                  ["What's worn and shown", onResetMeshes],
                  ["All shapes", onResetMorphs],
                  ["All colors, skin and menu settings", onResetMaterials],
                ] as const).map(([label, run]) => (
                  <button
                    key={label}
                    onClick={run}
                    className="flex items-center gap-2 rounded-lg border border-white/10 px-3 min-h-9 pointer-coarse:min-h-11 text-caption text-white/70 hover:bg-white/[0.05]"
                  >
                    <RotateCcw className="h-3 w-3" /> {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* ── Camera tab ── */}
          {activeTab === "camera" && (
            <div className="flex flex-col gap-4">
              <div>
                <p className="text-caption font-semibold text-white/50 mb-2">Quick Select</p>
                <div className="flex flex-wrap gap-1">
                  {presets.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => onPresetSelect(p)}
                      className={`px-2.5 py-1 rounded-lg text-caption font-medium transition-all border ${
                        activePreset.id === p.id
                          ? "bg-cyan-500/30 border-cyan-400/70 text-cyan-200"
                          : "bg-black/30 border-white/10 text-white/50 hover:border-white/30 hover:text-white/80"
                      }`}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>

              {/* ── Custom angles ── position the model, name it, Save. Persists
                   per-model in sceneSettings.cameraPresets. */}
              <div className="border-t border-white/10 pt-3">
                <p className="text-caption font-semibold text-white/50 mb-2">Saved Angles</p>
                {cameraPresets.length > 0 && (
                  <div className="flex flex-wrap gap-1 mb-2">
                    {cameraPresets.map((p) => (
                      <div
                        key={p.id}
                        className={`group flex items-center rounded-lg text-caption font-medium border ${
                          activePreset.id === p.id
                            ? "bg-cyan-500/30 border-cyan-400/70 text-cyan-200"
                            : "bg-black/30 border-white/10 text-white/50 hover:border-white/30 hover:text-white/80"
                        }`}
                      >
                        <button
                          onClick={() => onPresetSelect(p)}
                          className="pl-2.5 pr-1.5 py-1"
                          title="Go to this angle"
                        >
                          {p.name}
                        </button>
                        <button
                          onClick={() => onDeleteCameraPreset(p.id)}
                          className="pr-1.5 pl-0.5 py-1 text-white/30 hover:text-red-300"
                          title="Delete angle"
                          aria-label={`Delete ${p.name}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-1">
                  <input
                    type="text"
                    value={newCamName}
                    onChange={(e) => setNewCamName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && hasCameraView) {
                        onSaveCameraPreset(newCamName.trim() || `Angle ${cameraPresets.length + 1}`);
                        setNewCamName("");
                      }
                    }}
                    placeholder="Name this angle…"
                    className="flex-1 px-2.5 py-1 bg-black/30 border border-white/10 rounded-lg text-caption text-white placeholder-white/30 focus:outline-none focus:border-cyan-500/50"
                  />
                  <button
                    onClick={() => {
                      onSaveCameraPreset(newCamName.trim() || `Angle ${cameraPresets.length + 1}`);
                      setNewCamName("");
                    }}
                    disabled={!hasCameraView}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-caption font-medium border border-cyan-500/40 bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Save current view as a custom angle"
                  >
                    <Save className="h-3 w-3" /> Save
                  </button>
                </div>
                <p className="text-white/30 text-caption mt-1.5">Rotate/zoom to frame the shot, then Save. Name it to match a Quick Select (e.g. “Face”) to override that button.</p>
              </div>

              <div className="border-t border-white/10 pt-3">
              {/* Photo snap */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <p className="text-caption font-semibold text-white/50">Avatar Photo</p>
                  {onToggleFrame && (
                    <button
                      onClick={onToggleFrame}
                      className={`flex items-center gap-1 px-2 py-0.5 rounded text-caption font-medium border transition-all ${
                        showFrame
                          ? "bg-cyan-500/20 border-cyan-400/50 text-cyan-300"
                          : "bg-black/20 border-white/10 text-white/40 hover:text-white/70"
                      }`}
                    >
                      Frame
                    </button>
                  )}
                </div>
                {photoLoadFailed ? (
                  <p className="mb-2 text-caption text-white/40">No photo yet. Snap one from the current view.</p>
                ) : (
                <div className="mx-auto mb-2 aspect-[3/4] w-full max-w-[9rem] relative overflow-hidden rounded-lg border border-white/10 bg-black/30">
                    <img
                      key={snapPhotoUrl ?? currentPhotoUrl}
                      src={snapPhotoUrl ?? currentPhotoUrl}
                      alt="Avatar photo"
                      className="w-full h-full object-cover object-top"
                      onError={() => setPhotoLoadFailed(true)}
                    />
                </div>
                )}
                <button
                  onClick={() => void handleSnap()}
                  disabled={snapping || !onSnap}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-white/10 bg-white/5 text-caption text-white/70 hover:bg-white/10 hover:text-white transition disabled:opacity-40"
                >
                  {snapping ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Aperture className="h-3.5 w-3.5" />}
                  {snapping ? "Capturing…" : "Snap Photo"}
                </button>
                {snapError && <p className="text-caption text-red-400/70 mt-1 text-center">Snap failed — try again</p>}
              </div>

              </div>
            </div>
          )}

          {/* ── Animations tab ── */}
          {activeTab === "animations" && (
            <div className="flex flex-col gap-2">
              {/* Mode toggle */}
              <div className="flex gap-1 p-0.5 bg-black/30 rounded-lg border border-white/5">
                {(["play", "triggers", "votes"] as const).map(mode => (
                  <button
                    key={mode}
                    onClick={() => setAnimationMode(mode)}
                    className={`flex-1 py-1 rounded-md text-caption font-medium transition-all capitalize ${
                      animationMode === mode
                        ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/30"
                        : "text-white/30 hover:text-white/60 border border-transparent"
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>

              {animationMode === "play" && (
                <div className="flex flex-col gap-1">
                  <button
                    onClick={() => onClipSelect(null)}
                    className={`px-3 py-1.5 rounded-lg text-caption font-medium transition-all border ${
                      activeClipName === null
                        ? "bg-cyan-500/30 border-cyan-400/70 text-cyan-200"
                        : "bg-black/30 border-white/10 text-white/50 hover:border-white/30 hover:text-white/80"
                    }`}
                  >
                    Procedural
                  </button>
                  {availableClips
                    .filter((name) => !searchFilter || name.toLowerCase().includes(searchFilter.toLowerCase()))
                    .map((name) => {
                      const pick = (
                        <button
                          key={name}
                          onClick={() => onClipSelect(activeClipName === name ? null : name)}
                          className={`min-w-0 flex-1 truncate px-3 py-1.5 rounded-lg text-caption font-medium transition-all border text-left ${
                            activeClipName === name
                              ? "bg-cyan-500/30 border-cyan-400/70 text-cyan-200"
                              : "bg-black/30 border-white/10 text-white/50 hover:border-white/30 hover:text-white/80"
                          }`}
                        >
                          {name}
                        </button>
                      );
                      if (!savedClipNames?.has(name)) return pick;
                      const icon = "shrink-0 inline-flex h-8 w-8 max-sm:h-11 max-sm:w-11 items-center justify-center rounded-lg border border-white/10 bg-black/30 text-white/50 hover:border-white/30 hover:text-white/90";
                      return (
                        <div key={name} className="flex items-center gap-1" data-saved-clip={name}>
                          {pick}
                          {onEditSaved && (
                            <button type="button" aria-label={`Edit ${name}`} title="Edit in the pose editor" className={icon} onClick={() => onEditSaved(name)}>
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {onDeleteSaved && (
                            <button type="button" aria-label={`Delete ${name}`} title="Delete this animation" className={`${icon} hover:text-red-300`} onClick={() => onDeleteSaved(name)}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  {availableClips.length === 0 && (
                    <p className="text-caption text-white/30 text-center py-4">No animations available</p>
                  )}
                </div>
              )}

              {animationMode === "triggers" && <AnimationTriggersAdmin />}
              {animationMode === "votes" && <ClipVotesReview modelPath={modelPath} />}
            </div>
          )}

          {/* ── Model tab ── */}
          {activeTab === "model" && (
            <div className="flex flex-col gap-4">
              {/* Model name + rename */}
              <div>
                <p className="text-caption font-semibold text-white/50 mb-1.5">Model</p>
                {renameEditing ? (
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={renameName}
                      onChange={(e) => setRenameName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleRenameConfirm();
                        if (e.key === "Escape") { setRenameEditing(false); setRenameName(""); }
                      }}
                      autoFocus
                      disabled={renaming}
                      className="flex-1 min-w-0 px-2 py-1 bg-black/40 border border-white/15 rounded text-caption text-white focus:outline-none focus:border-cyan-500/50 disabled:opacity-50"
                    />
                    <button onClick={() => void handleRenameConfirm()} disabled={renaming} className="text-emerald-400/70 hover:text-emerald-400 disabled:opacity-40 p-0.5">
                      {renaming ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                    </button>
                    <button onClick={() => { setRenameEditing(false); setRenameName(""); }} disabled={renaming} className="text-white/40 hover:text-white/70 p-0.5">
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 group">
                    <span className="text-caption text-white/70 truncate flex-1 font-mono">{modelDisplayName}</span>
                    <button
                      onClick={() => { setRenameEditing(true); setRenameName(modelDisplayName); }}
                      className="text-white/40 hover:text-white/80 p-1"
                      title="Rename model file"
                      aria-label="Rename model file"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleDeleteModel()}
                disabled={deletingModel || availableModels.length <= 1}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-rose-400/20 bg-rose-500/8 text-caption text-rose-100/85 hover:bg-rose-500/14 transition disabled:cursor-not-allowed disabled:opacity-40"
              >
                {deletingModel ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                {availableModels.length <= 1 ? "Keep at least one avatar" : deletingModel ? "Deleting Avatar…" : "Delete Avatar"}
              </button>
              {deleteError && <p className="text-caption text-red-400/70 -mt-2">{deleteError}</p>}

              {discovery && (
                <div>
                  <p className="text-caption font-semibold text-white/50 mb-1">Model Info</p>
                  <div className="text-caption text-white/40 font-mono space-y-0.5">
                    <p>{discovery.meshes.length} meshes</p>
                    <p>{discovery.morphTargets.length} morph targets</p>
                    <p>{discovery.boneCount} bones</p>
                    <p>{discovery.embeddedAnimations.length} embedded animations</p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ── Bones tab ── */}
          <div style={{ display: activeTab === "bones" ? undefined : "none" }}>
            {debugReadout && <div className="mb-4">{debugReadout}</div>}
            {hasCameraView && (
              <div className="mb-4">
                <p className="text-caption font-semibold text-white/50 mb-1">Current View</p>
                <p className="text-cyan-300/60 text-caption font-mono break-all"><CameraReadoutText /></p>
              </div>
            )}
            <div className="mb-4">
                <p className="text-caption font-semibold text-white/50 mb-1">Controls</p>
                <div className="text-caption text-white/40 font-mono space-y-0.5">
                  <p>left drag · orbit</p>
                  <p>right drag · pan</p>
                  <p>scroll · zoom</p>
                </div>
              </div>


            <div className="mb-4">
              <p className="text-caption font-semibold text-white/50 mb-2">Arm Space</p>
              <SliderRow
                label="Offset"
                value={armSpaceOffset}
                min={-90}
                max={90}
                step={1}
                onChange={onArmSpaceChange}
                format={(v) => `${v}°`}
              />
            </div>
            {bonesVisited && <BonesTab
              key={modelPath}
              modelPath={modelPath}
              isVrm={isVrm}
              discovery={discovery}
              onMorphTargetOverrideChange={onMorphTargetOverrideChange}
              onMorphPreview={onMorphPreview}
              onBoneTest={onBoneTest}
            />}
          </div>

          {/* ── Scene tab ── */}
          {activeTab === "scene" && (
            <SceneTab settings={sceneSettings} onChange={onSceneSettingsChange} />
          )}

        </div>
        </div>
      </div>
    </>
  );
}
