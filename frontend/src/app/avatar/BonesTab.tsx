"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, Loader2, RotateCcw, Save, Wand2, X } from "lucide-react";
import RetryButton from "../(app)/(dashboard)/tasks/_components/RetryButton";
import { ALL_STANDARD_BONES, STANDARD_BONE_GROUPS, VRM_BONE_TO_MIXAMO, autoMapBones } from "@/lib/boneMapping";
import { boneMappingChange, keepLaterEdits, type MorphTargetMappings } from "@/lib/boneMappingChange";
import { Select, type SelectOption } from "@/lib/ui/Select";
import { extractModelBones, type ModelBoneData, type MorphTargetEntry } from "@/app/avatar/modelBoneExtractor";
import { fetchBoneMapping, type SavedBoneMapping } from "./persistence";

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

/** The mapping to show: a VRM's own bones, else the saved one, else a guess by name. */
function startingBones(data: ModelBoneData, saved: SavedBoneMapping | null): Record<string, string> {
  if (data.vrmHumanoidMapping) {
    return Object.fromEntries(Object.entries(data.vrmHumanoidMapping)
      .filter(([bone]) => VRM_BONE_TO_MIXAMO[bone])
      .map(([bone, nodeName]) => [VRM_BONE_TO_MIXAMO[bone], nodeName]));
  }
  if (saved && Object.keys(saved.mapping ?? {}).length > 0) return saved.mapping;
  return autoMapBones(new Set(data.allBoneNames));
}

const startingMorphs = (data: ModelBoneData, saved: SavedBoneMapping | null): MorphTargetMappings =>
  saved?.morphTargets ?? autoDetectMorphs(data.allMorphTargets);

/** Studio's Debug view: the one place an avatar's bones and lip-sync shapes are
 * mapped. A VRM names its own bones, so there they are only shown. */
export default function BonesTab({
  modelPath,
  isVrm,
  onMorphTargetOverrideChange,
  onMorphPreview,
  onBoneTest,
}: {
  modelPath: string;
  isVrm: boolean;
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
  const [saved, setSaved] = useState<SavedBoneMapping | null>(null);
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

        setSaved(savedRes);
        setBoneMapping(startingBones(extracted, savedRes));
        setMorphTargets(startingMorphs(extracted, savedRes));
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
    setDirty(false); // An edit made while saving sets it again.
    try {
      // A VRM's bones come from its file, so none are stored for it.
      const change = boneMappingChange(
        { mapping: isVrm ? saved?.mapping ?? {} : startingBones(boneData, saved), morphTargets: startingMorphs(boneData, saved) },
        { mapping: isVrm ? {} : boneMapping, morphTargets },
      );
      const res = await fetch("/api/avatar/bone-mapping", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelPath, rigType: boneData.rigType, allBoneNames: boneData.allBoneNames, ...change }),
      });
      if (!res.ok) throw new Error("Save failed");
      // What's stored now, with any other window's edits in it.
      const stored = await res.json() as SavedBoneMapping;
      const shapes = stored.morphTargets ?? {};
      setSaved(stored);
      if (!isVrm) setBoneMapping((current) => keepLaterEdits(stored.mapping, boneMapping, current));
      setMorphTargets((current) => keepLaterEdits(shapes, morphTargets, current));
      // Propagate to viewer so it uses the new morph targets immediately
      onMorphTargetOverrideChange(shapes);
    } catch (err) {
      setDirty(true);
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    if (!boneData) return;
    setBoneMapping(startingBones(boneData, saved));
    setMorphTargets(startingMorphs(boneData, saved));
    setDirty(false);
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

  const boneOptions = useMemo<SelectOption[]>(
    () => [...new Set(boneData?.allBoneNames)].map((name) => ({ value: name, label: name })),
    [boneData],
  );
  const morphOptions = useMemo<SelectOption[]>(
    () => (boneData?.allMorphTargets ?? []).map((m) => ({ value: m.key, label: m.morphName, description: m.meshName })),
    [boneData],
  );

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
            {isVrm && <p className="font-sans">A VRM names its own bones, so they can't be changed here.</p>}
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
                              options={boneOptions}
                              readOnly={isVrm}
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
              options={morphOptions}
              onChange={(v) => handleMorphChange("mouthOpen", v)}
              previewing={previewKey === morphTargets.mouthOpen}
              onTogglePreview={() => togglePreview(morphTargets.mouthOpen)}
            />
            <MorphPicker
              label="Blink"
              value={morphTargets.blink}
              options={morphOptions}
              onChange={(v) => handleMorphChange("blink", v)}
              previewing={previewKey === morphTargets.blink}
              onTogglePreview={() => togglePreview(morphTargets.blink)}
            />
          </div>
        </div>
      )}

      {boneData && boneData.allMorphTargets.length === 0 && (
        <div className="border-t border-white/10 pt-3">
          <p className="text-caption text-white/30">No morph targets in this model.</p>
        </div>
      )}

      {boneData && (
        <div className="flex gap-1.5">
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
          <button
            onClick={handleReset}
            disabled={saving || !dirty}
            className="flex items-center gap-1 px-2 py-1 rounded-lg text-caption text-white/50 border border-white/10 hover:bg-white/5 transition disabled:opacity-30"
          >
            <RotateCcw className="h-3 w-3" /> Reset
          </button>
          {saved && !dirty && !saving && (
            <span className="flex items-center gap-1 text-caption text-emerald-300/60">
              <Check className="h-3 w-3" /> Saved
            </span>
          )}
        </div>
      )}

      {!boneData && !loading && (
        <p className="text-caption text-white/30 text-center py-4">Load a model to inspect bones.</p>
      )}
    </div>
  );
}

/** One bone: which of the model's bones it is, and a TEST toggle. */
function BonePicker({
  label,
  required,
  value,
  options,
  readOnly,
  onChange,
  testing,
  onToggleTest,
}: {
  label: string;
  required: boolean;
  value: string | undefined;
  options: SelectOption[];
  readOnly: boolean;
  onChange: (v: string | undefined) => void;
  testing: boolean;
  onToggleTest: () => void;
}) {
  return (
    <div className="flex items-center gap-1 w-full">
      <span className={`text-caption w-20 shrink-0 truncate font-mono ${required ? "text-white/60" : "text-white/35"}`} title={label}>
        {label}
      </span>
      {readOnly ? (
        <span className="flex-1 min-w-0 py-0.5 text-caption font-mono truncate text-white/60" title={value}>{value ?? "—"}</span>
      ) : (
        <Select
          className="flex-1 min-w-0"
          triggerClassName="font-mono"
          size="sm"
          ariaLabel={label}
          searchPlaceholder="Search bones…"
          menuMinWidth={180}
          // A saved bone this model doesn't have still shows its name.
          placeholder={value ?? "—"}
          value={value ?? ""}
          options={value ? [{ value: "", label: "None" }, ...options] : options}
          onChange={(v) => onChange(v || undefined)}
        />
      )}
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
    </div>
  );
}

/** Which of the model's shapes a lip-sync or blink movement uses. */
function MorphPicker({
  label,
  value,
  options,
  onChange,
  previewing,
  onTogglePreview,
}: {
  label: string;
  value: string | undefined;
  options: SelectOption[];
  onChange: (v: string | undefined) => void;
  previewing: boolean;
  onTogglePreview: () => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-caption text-white/40 w-16 shrink-0">{label}</span>
      <Select
        className="flex-1 min-w-0"
        triggerClassName="font-mono"
        size="sm"
        ariaLabel={label}
        searchPlaceholder="Search shapes…"
        menuMinWidth={180}
        placeholder="not set"
        value={value ?? ""}
        options={options}
        onChange={onChange}
      />
      {value && (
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
          aria-label={`Clear ${label}`}
          className="text-white/20 hover:text-white/50 transition"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}
