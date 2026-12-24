"use client";

import { Canvas, useFrame, useLoader } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { keepModelFiles } from "./avatar/modelFiles";
import type { VRM } from "@pixiv/three-vrm";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  RotateCcw,
  Save,
  Wand2,
  X,
} from "lucide-react";
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Select } from "@/lib/ui";
import type { SelectOption } from "@/lib/ui";
import { trackResizePointer } from "./chat/resizePointer";
import { registerVrmPlugin } from "./avatar/loaderSetup";
import RendererCleanup from "./avatar/RendererCleanup";
import SafeEnvironment from "./avatar/SafeEnvironment";
import { useAvatarStore } from "./useAvatarStore";
import { notify } from "@/app/notifications";
import { notifyRequestFailure } from "@/app/notifications/notifyRequestFailure";
import { RequestError } from "@/lib/requestError";
import {
  STANDARD_BONE_GROUPS,
  ALL_STANDARD_BONES,
  REQUIRED_BONES,
  MIXAMO_TO_VRM_BONE,
  VRM_BONE_TO_MIXAMO,
  autoMapBones,
  type RigType,
} from "@/lib/boneMapping";
import {
  extractModelBones,
  type ModelBoneData,
  type BoneInfo,
  type MorphTargetEntry,
} from "@/lib/modelBoneExtractor";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface MorphTargetMappings {
  mouthOpen?: string; // "MeshName::MorphName" for lip sync
  blink?: string;     // "MeshName::MorphName" for auto-blink
}

interface SavedBoneMapping {
  id?: string;
  modelPath: string;
  rigType: string;
  mapping: Record<string, string>;
  allBoneNames?: string[];
  morphTargets?: MorphTargetMappings;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function rigTypeBadge(rigType: RigType | string) {
  const colors: Record<string, string> = {
    mixamo: "bg-green-500/15 text-green-300 border-green-400/20",
    vroid: "bg-violet-500/15 text-violet-300 border-violet-400/20",
    cc3: "bg-orange-500/15 text-orange-300 border-orange-400/20",
    blender: "bg-blue-500/15 text-blue-300 border-blue-400/20",
    rigify: "bg-cyan-500/15 text-cyan-300 border-cyan-400/20",
    unknown: "bg-white/10 text-white/50 border-white/10",
  };
  return colors[rigType] ?? colors.unknown;
}

/** Known mouth-open morph target names in priority order (same as AvatarViewer) */
const MOUTH_MORPH_NAMES = [
  "JawOpen", "jawOpen", "Jaw_Open", "Mouth-Open", "mouthOpen", "Mouth_Open",
  "vrc.v_aa", "AA", "A", "viseme_aa", "viseme_AA",
  "Fcl_MTH_A", "MTH_A", "mouth_a", "\u3042", // あ
];
const MOUTH_MORPH_PATTERNS = [/jaw.?open/i, /mouth.?open/i, /^vrc\.v_aa$/i, /viseme.*aa/i];

/** Known blink morph target names */
const BLINK_MORPH_NAMES = [
  "EyeClosed", "Eyes-Blink", "eyesClosed", "Blink",
  "Fcl_EYE_Close", "EYE_Close", "eye_close",
];
const BLINK_MORPH_PATTERNS = [/blink/i, /eye.?close/i];

function autoDetectMorphTargets(boneData: ModelBoneData): MorphTargetMappings {
  const result: MorphTargetMappings = {};
  const morphs = boneData.allMorphTargets;

  // VRM with expressions — lip sync handled via VRM expression system, not morph targets
  if (boneData.vrmExpressions?.includes("aa")) {
    // Still try to detect blink morph as fallback
  }

  // Find mouth morph: exact name match first, then pattern match
  if (!result.mouthOpen) {
    const lowerMap = new Map(morphs.map((m) => [m.morphName.toLowerCase(), m.key]));
    for (const name of MOUTH_MORPH_NAMES) {
      const key = lowerMap.get(name.toLowerCase());
      if (key) { result.mouthOpen = key; break; }
    }
  }
  if (!result.mouthOpen) {
    for (const m of morphs) {
      if (MOUTH_MORPH_PATTERNS.some((p) => p.test(m.morphName))) {
        result.mouthOpen = m.key;
        break;
      }
    }
  }

  // Find blink morph
  if (!result.blink) {
    const lowerMap = new Map(morphs.map((m) => [m.morphName.toLowerCase(), m.key]));
    for (const name of BLINK_MORPH_NAMES) {
      const key = lowerMap.get(name.toLowerCase());
      if (key) { result.blink = key; break; }
    }
  }
  if (!result.blink) {
    for (const m of morphs) {
      if (BLINK_MORPH_PATTERNS.some((p) => p.test(m.morphName))) {
        result.blink = m.key;
        break;
      }
    }
  }

  return result;
}

function modelTypeFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "vrm") return "VRM";
  if (ext === "fbx") return "FBX";
  if (ext === "glb" || ext === "gltf") return "GLB";
  return ext.toUpperCase();
}

// ─── Bone Tree Component ────────────────────────────────────────────────────

function BoneTree({
  bones,
  mappedBones,
  onBoneClick,
  focusedSlot,
}: {
  bones: BoneInfo[];
  mappedBones: Set<string>;
  onBoneClick: (boneName: string) => void;
  focusedSlot: string | null;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  // Index children by parent once so rendering the tree stays linear.
  const { roots, childrenByParent } = useMemo(() => {
    const byParent = new Map<string, BoneInfo[]>();
    const rootBones: BoneInfo[] = [];
    for (const b of bones) {
      if (!b.parentName) { rootBones.push(b); continue; }
      const list = byParent.get(b.parentName);
      if (list) list.push(b); else byParent.set(b.parentName, [b]);
    }
    return { roots: rootBones, childrenByParent: byParent };
  }, [bones]);

  const toggle = (name: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const renderBone = (bone: BoneInfo) => {
    const children = childrenByParent.get(bone.name) ?? [];
    const hasChildren = children.length > 0;
    const isCollapsed = collapsed.has(bone.name);
    const isMapped = mappedBones.has(bone.name);

    return (
      <div key={bone.name} className="select-none">
        <div
          className={`group flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption transition
            ${focusedSlot ? "cursor-pointer hover:bg-white/10" : ""}
            ${isMapped ? "text-emerald-300" : "text-white/60"}`}
          style={{ paddingLeft: `${bone.depth * 12 + 4}px` }}
          onClick={() => focusedSlot && onBoneClick(bone.name)}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggle(bone.name);
              }}
              className="shrink-0 rounded p-0.5 hover:bg-white/10"
            >
              {isCollapsed ? (
                <ChevronRight className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>
          ) : (
            <span className="w-4" />
          )}
          <span className="truncate font-mono text-caption">{bone.name}</span>
          {isMapped && (
            <Check className="ml-auto h-3 w-3 shrink-0 text-emerald-400/50" />
          )}
        </div>
        {hasChildren && !isCollapsed && children.map(renderBone)}
      </div>
    );
  };

  return (
    <div className="max-h-[600px] overflow-y-auto pr-1">{roots.map(renderBone)}</div>
  );
}

// ─── Bone Mapping Row ───────────────────────────────────────────────────────

function BoneMappingRow({
  mixamoName,
  required,
  mappedTo,
  isVrm,
  allBoneNames,
  isFocused,
  onFocus,
  onChange,
}: {
  mixamoName: string;
  required: boolean;
  mappedTo: string | undefined;
  isVrm: boolean;
  allBoneNames: string[];
  isFocused: boolean;
  onFocus: () => void;
  onChange: (value: string | undefined) => void;
}) {
  const [search, setSearch] = useState("");
  const [showDropdown, setShowDropdown] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    if (!search) return allBoneNames.slice(0, 20);
    const lower = search.toLowerCase();
    return allBoneNames.filter((n) => n.toLowerCase().includes(lower)).slice(0, 20);
  }, [search, allBoneNames]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!showDropdown) return;
    const handle = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node) &&
        inputRef.current &&
        !inputRef.current.contains(e.target as Node)
      ) {
        setShowDropdown(false);
        setSearch("");
      }
    };
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, [showDropdown]);

  const vrmBoneName = MIXAMO_TO_VRM_BONE[mixamoName];

  return (
    <div
      className={`grid grid-cols-[1fr_1fr_24px] items-center gap-2 rounded-lg px-2 py-1 transition
        ${isFocused ? "bg-cyan-500/10 border border-cyan-400/20" : "border border-transparent hover:bg-white/[0.03]"}`}
    >
      {/* Standard bone name */}
      <div className="min-w-0">
        <span className={`text-caption font-mono ${required ? "text-white/80" : "text-white/50"}`}>
          {mixamoName}
        </span>
        {vrmBoneName && (
          <span className="ml-1.5 text-caption text-white/25">{vrmBoneName}</span>
        )}
      </div>

      {/* Mapped bone */}
      <div className="relative min-w-0">
        {isVrm ? (
          <span
            className={`block truncate rounded-md px-2 py-0.5 text-caption font-mono
              ${mappedTo ? "bg-white/5 text-white/40" : "bg-white/[0.02] text-white/20 italic"}`}
          >
            {mappedTo ?? "—"}
          </span>
        ) : (
          <>
            <input
              ref={inputRef}
              type="text"
              value={showDropdown ? search : mappedTo ?? ""}
              placeholder="click to map…"
              readOnly={!showDropdown}
              onChange={(e) => setSearch(e.target.value)}
              onFocus={() => {
                onFocus();
                setShowDropdown(true);
                setSearch("");
              }}
              className={`w-full truncate rounded-md border px-2 py-0.5 text-caption font-mono transition
                focus:outline-none
                ${mappedTo ? "border-white/10 bg-white/5 text-white/70" : "border-white/7 bg-white/[0.02] text-white/30"}
                ${showDropdown ? "border-cyan-400/30 bg-slate-800" : ""}`}
            />
            {showDropdown && (
              <div
                ref={dropdownRef}
                className="absolute left-0 right-0 top-full z-50 mt-1 max-h-48 overflow-y-auto rounded-lg border border-white/15 bg-slate-900 shadow-xl"
              >
                {mappedTo && (
                  <button
                    type="button"
                    onClick={() => {
                      onChange(undefined);
                      setShowDropdown(false);
                      setSearch("");
                    }}
                    className="w-full px-2 py-1 text-left text-caption text-red-300/70 hover:bg-red-500/10 transition"
                  >
                    Clear mapping
                  </button>
                )}
                {filtered.length === 0 ? (
                  <div className="px-2 py-2 text-caption text-white/30">No matches</div>
                ) : (
                  filtered.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => {
                        onChange(name);
                        setShowDropdown(false);
                        setSearch("");
                      }}
                      className={`w-full px-2 py-1 text-left font-mono text-caption transition hover:bg-white/10
                        ${name === mappedTo ? "text-emerald-300 bg-emerald-500/10" : "text-white/70"}`}
                    >
                      {name}
                    </button>
                  ))
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Status indicator */}
      <div className="flex justify-center">
        {mappedTo ? (
          <Check className="h-3.5 w-3.5 text-emerald-400" />
        ) : required ? (
          <X className="h-3.5 w-3.5 text-red-400" />
        ) : (
          <span className="h-3.5 w-3.5 rounded-full border border-white/10" />
        )}
      </div>
    </div>
  );
}

// ─── 3D Model Preview ───────────────────────────────────────────────────────

/** Lightweight model preview that applies morph overrides for testing */
function PreviewModel({
  modelPath,
  activeMorphKey,
}: {
  modelPath: string;
  activeMorphKey: string | null;
}) {
  const ext = modelPath.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "vrm" || ext === "glb" || ext === "gltf") {
    return <PreviewGltfModel modelPath={modelPath} activeMorphKey={activeMorphKey} />;
  }
  return <PreviewFbxModel modelPath={modelPath} activeMorphKey={activeMorphKey} />;
}

function PreviewFbxModel({ modelPath, activeMorphKey }: { modelPath: string; activeMorphKey: string | null }) {
  const fbx = useLoader(FBXLoader, modelPath, keepModelFiles);
  const prevKeyRef = useRef<string | null>(null);

  useFrame(() => {
    // Reset previous morph
    if (prevKeyRef.current && prevKeyRef.current !== activeMorphKey) {
      applyMorphToScene(fbx, prevKeyRef.current, 0);
    }
    // Apply current morph
    if (activeMorphKey) {
      applyMorphToScene(fbx, activeMorphKey, 1);
    }
    prevKeyRef.current = activeMorphKey;
  });

  return <primitive object={fbx} />;
}

function PreviewGltfModel({ modelPath, activeMorphKey }: { modelPath: string; activeMorphKey: string | null }) {
  const isVrm = modelPath.toLowerCase().endsWith(".vrm");
  const gltf = useLoader(GLTFLoader, modelPath, (loader) => {
    keepModelFiles(loader);
    if (isVrm) registerVrmPlugin(loader);
  });
  const scene = gltf.scene;
  const vrm = isVrm ? (gltf.userData.vrm as VRM | undefined) : undefined;
  const prevKeyRef = useRef<string | null>(null);
  const loggedRef = useRef(false);

  // Log available morphs once for debugging. Use an effect so we don't
  // mutate refs or traverse the scene during render (react-hooks/refs).
  useEffect(() => {
    if (loggedRef.current) return;
    loggedRef.current = true;
    scene.traverse((c) => {
      const mesh = c as THREE.Mesh;
      if (mesh.isMesh && mesh.morphTargetDictionary) {
        console.log(`[Preview] Mesh "${mesh.name}" morphs:`, Object.keys(mesh.morphTargetDictionary));
      }
    });
  }, [scene]);

  useFrame((_, delta) => {
    // Reset previous morph
    if (prevKeyRef.current && prevKeyRef.current !== activeMorphKey) {
      applyMorphToScene(scene, prevKeyRef.current, 0);
    }
    // Apply current morph
    if (activeMorphKey) {
      applyMorphToScene(scene, activeMorphKey, 1);
    }
    prevKeyRef.current = activeMorphKey;
    vrm?.update(delta);
  });

  return <primitive object={scene} />;
}

/**
 * Apply a morph value to a scene by "MeshName::MorphName" key.
 * GLB models split multi-material meshes into multiple THREE.Mesh children
 * that share the same morph targets — we must apply to ALL of them.
 */
function applyMorphToScene(root: THREE.Object3D, key: string, value: number) {
  const sep = key.indexOf("::");
  if (sep === -1) return;
  const morphName = key.substring(sep + 2);
  root.traverse((c) => {
    const mesh = c as THREE.Mesh;
    if (!mesh.isMesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;
    const idx = mesh.morphTargetDictionary[morphName];
    if (idx !== undefined) {
      mesh.morphTargetInfluences[idx] = value;
    }
  });
}

function ModelPreview({
  modelPath,
  activeMorphKey,
}: {
  modelPath: string;
  activeMorphKey: string | null;
}) {
  return (
    <div className="h-full min-h-[280px] w-full overflow-hidden rounded-xl border border-white/10 bg-black/40">
      <Canvas camera={{ position: [0, 1.4, 2.5], fov: 35 }}>
        <RendererCleanup />
        <ambientLight intensity={0.6} />
        <directionalLight position={[2, 3, 2]} intensity={1} />
        <SafeEnvironment preset="city" />
        <Suspense fallback={null}>
          <PreviewModel modelPath={modelPath} activeMorphKey={activeMorphKey} />
        </Suspense>
        <OrbitControls target={[0, 1.3, 0]} enablePan screenSpacePanning />
      </Canvas>
    </div>
  );
}

// ─── Morph Target Picker ─────────────────────────────────────────────────────

function MorphTargetPicker({
  label,
  value,
  morphTargets,
  onChange,
  testing,
  onToggleTest,
}: {
  label: string;
  value: string | undefined;
  morphTargets: MorphTargetEntry[];
  onChange: (value: string | undefined) => void;
  testing: boolean;
  onToggleTest: () => void;
}) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    if (!search) return morphTargets.slice(0, 30);
    const lower = search.toLowerCase();
    return morphTargets.filter((m) => m.key.toLowerCase().includes(lower)).slice(0, 30);
  }, [search, morphTargets]);

  useEffect(() => {
    if (!open) return;
    const handle = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setSearch("");
      }
    };
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, [open]);

  const current = morphTargets.find((m) => m.key === value);

  return (
    <div ref={ref} className="relative">
      <label className="mb-1 block text-caption text-white/50">{label}</label>
      <div className="flex gap-1.5">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className={`flex-1 rounded-lg border px-2.5 py-1.5 text-left text-caption font-mono transition
            ${value
              ? "border-emerald-400/15 bg-emerald-500/5 text-emerald-300"
              : "border-white/10 bg-white/5 text-white/30"}`}
        >
          {current ? (
            <span>
              <span className="text-white/40">{current.meshName}::</span>
              {current.morphName}
            </span>
          ) : (
            "Not set — click to select"
          )}
        </button>
        {value && (
          <button
            type="button"
            onClick={onToggleTest}
            title={testing ? "Stop preview" : "Preview this morph on the 3D model"}
            className={`shrink-0 rounded-lg border px-2 py-1.5 text-caption transition
              ${testing
                ? "border-amber-400/30 bg-amber-500/20 text-amber-200"
                : "border-white/10 bg-white/5 text-white/50 hover:bg-white/10 hover:text-white/70"}`}
          >
            {testing ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>
      {open && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 rounded-lg border border-white/15 bg-slate-900 shadow-xl">
          <div className="border-b border-white/10 p-1.5">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search morphs…"
              autoFocus
              className="w-full rounded-md border border-white/10 bg-white/5 px-2 py-1 text-caption text-white placeholder:text-white/25 focus:border-white/25 focus:outline-none"
            />
          </div>
          <div className="max-h-48 overflow-y-auto">
            {value && (
              <button
                type="button"
                onClick={() => { onChange(undefined); setOpen(false); setSearch(""); }}
                className="w-full px-2.5 py-1 text-left text-caption text-red-300/70 hover:bg-red-500/10 transition"
              >
                Clear
              </button>
            )}
            {filtered.length === 0 ? (
              <div className="px-2.5 py-2 text-caption text-white/30">No matches</div>
            ) : (
              filtered.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => { onChange(m.key); setOpen(false); setSearch(""); }}
                  className={`w-full px-2.5 py-1 text-left text-caption transition hover:bg-white/10
                    ${m.key === value ? "text-emerald-300 bg-emerald-500/10" : "text-white/70"}`}
                >
                  <span className="font-mono">
                    <span className="text-white/30">{m.meshName}::</span>
                    {m.morphName}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Resizable Split Panel ───────────────────────────────────────────────────

function ResizableSplitPanel({
  left,
  right,
}: {
  left: React.ReactNode;
  right: React.ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [leftPct, setLeftPct] = useState(55); // initial split: 55% left
  // Use state for dragging so the JSX can read it in render without
  // tripping react-hooks/refs.
  const [dragging, setDragging] = useState(false);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    setDragging(true);
    trackResizePointer(e, {
      project: (ev) => {
        if (!containerRef.current) return null;
        const rect = containerRef.current.getBoundingClientRect();
        const pct = ((ev.clientX - rect.left) / rect.width) * 100;
        return Math.max(25, Math.min(75, pct));
      },
      apply: setLeftPct,
      finish: () => setDragging(false),
    });
  }, []);

  return (
    <div
      ref={containerRef}
      className="flex gap-0 min-h-[300px]"
      style={{ userSelect: dragging ? "none" : undefined }}
    >
      {/* Left panel */}
      <div style={{ width: `${leftPct}%` }} className="min-w-0 shrink-0">
        {left}
      </div>

      {/* Drag handle */}
      <div
        className="group flex w-3 shrink-0 cursor-col-resize items-center justify-center"
        style={{ touchAction: "none" }}
        onPointerDown={handlePointerDown}
      >
        <div className="h-8 w-1 rounded-full bg-white/10 transition group-hover:bg-white/30 group-active:bg-cyan-400/50" />
      </div>

      {/* Right panel */}
      <div className="min-w-0 flex-1">
        {right}
      </div>
    </div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function BoneMappingAdmin() {
  const { availableModels, fetchModels } = useAvatarStore();

  const [selectedModel, setSelectedModel] = useState<string>("");
  const modelOptions = useMemo<SelectOption[]>(
    () => [
      { value: "", label: "Choose a model…" },
      ...availableModels.map((m) => ({
        value: m.path,
        label: `${m.name} (${modelTypeFromPath(m.path)})`,
      })),
    ],
    [availableModels],
  );
  const [boneData, setBoneData] = useState<ModelBoneData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Current mapping state (editable for non-VRM)
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [morphTargets, setMorphTargets] = useState<MorphTargetMappings>({});
  const [savedMapping, setSavedMapping] = useState<SavedBoneMapping | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Focused slot for bone tree click-to-assign
  const [focusedSlot, setFocusedSlot] = useState<string | null>(null);

  // Active morph key for 3D preview testing
  const [activeMorphKey, setActiveMorphKey] = useState<string | null>(null);

  // Collapsed groups
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
    new Set(["Left Fingers", "Right Fingers"]),
  );

  // Load models on mount
  useEffect(() => {
    fetchModels();
  }, [fetchModels]);

  // Fetch saved mapping + extract bones when model changes
  const loadModel = useCallback(async (modelPath: string) => {
    if (!modelPath) {
      setBoneData(null);
      setMapping({});
      setMorphTargets({});
      setSavedMapping(null);
      setDirty(false);
      return;
    }

    setLoading(true);
    setError(null);
    setBoneData(null);

    try {
      // Fetch saved mapping from DB and extract bones in parallel
      const [savedRes, extractedBones] = await Promise.all([
        fetch(`/api/avatar/bone-mapping?modelPath=${encodeURIComponent(modelPath)}`)
          .then(async (r): Promise<SavedBoneMapping | null> => (r.ok ? (await r.json()) as SavedBoneMapping : null))
          .catch((): null => null),
        extractModelBones(modelPath),
      ]);

      setBoneData(extractedBones);

      const saved = savedRes?.id ? savedRes : null;
      setSavedMapping(saved);

      // Determine initial mapping
      if (extractedBones.vrmHumanoidMapping) {
        // VRM: convert VRM humanoid names → Mixamo names for display
        const vrmMap: Record<string, string> = {};
        for (const [vrmBone, nodeName] of Object.entries(
          extractedBones.vrmHumanoidMapping,
        )) {
          const mixamoName = VRM_BONE_TO_MIXAMO[vrmBone];
          if (mixamoName) vrmMap[mixamoName] = nodeName;
        }
        setMapping(vrmMap);
      } else if (saved?.mapping && Object.keys(saved.mapping).length > 0) {
        // Use saved mapping from DB
        setMapping(saved.mapping);
      } else {
        // Auto-map from bone names
        const boneNameSet = new Set(extractedBones.allBoneNames);
        setMapping(autoMapBones(boneNameSet));
      }

      // Restore morph target mappings from DB or auto-detect
      if (saved?.morphTargets) {
        setMorphTargets(saved.morphTargets);
      } else {
        setMorphTargets(autoDetectMorphTargets(extractedBones));
      }
      setDirty(false);
    } catch (err) {
      console.error("Failed to load model bones:", err);
      setError(err instanceof Error ? err.message : "Failed to load model");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // queueMicrotask wraps the loadModel call (which calls setState) in a
    // callback to satisfy react-hooks/set-state-in-effect.
    // Always load, including '' ("Choose a model…"), so the previous model is
    // cleared instead of staying on screen with a Save that no-ops.
    queueMicrotask(() => loadModel(selectedModel));
  }, [selectedModel, loadModel]);

  // ─── Actions ────────────────────────────────────────────────────────────

  const isVrm = boneData?.modelType === "vrm";

  const handleAutoMap = () => {
    if (!boneData || isVrm) return;
    const boneNameSet = new Set(boneData.allBoneNames);
    setMapping(autoMapBones(boneNameSet));
    setDirty(true);
  };

  const handleClearAll = () => {
    if (isVrm) return;
    setMapping({});
    setDirty(true);
  };

  const handleBoneChange = (mixamoName: string, value: string | undefined) => {
    setMapping((prev) => {
      const next = { ...prev };
      if (value) next[mixamoName] = value;
      else delete next[mixamoName];
      return next;
    });
    setDirty(true);
    setFocusedSlot(null);
  };

  const handleTreeBoneClick = (boneName: string) => {
    if (focusedSlot) {
      handleBoneChange(focusedSlot, boneName);
    }
  };

  const handleSave = async () => {
    if (!selectedModel || !boneData) return;
    setSaving(true);
    try {
      const body = {
        modelPath: selectedModel,
        rigType: boneData.rigType,
        mapping: isVrm ? {} : mapping,
        allBoneNames: boneData.allBoneNames,
        morphTargets,
      };
      const res = await fetch("/api/avatar/bone-mapping", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new RequestError((await res.json()).error || "Save failed", res.status);
      const saved = await res.json();
      setSavedMapping(saved);
      setDirty(false);
      notify.success("Bone mapping saved.");
    } catch (err) {
      notifyRequestFailure(err, "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    if (savedMapping?.mapping) {
      setMapping(savedMapping.mapping);
    } else if (boneData) {
      const boneNameSet = new Set(boneData.allBoneNames);
      setMapping(autoMapBones(boneNameSet));
    }
    // Morph target edits are part of the same dirty state; restore them too.
    if (savedMapping?.morphTargets) {
      setMorphTargets(savedMapping.morphTargets);
    } else if (boneData) {
      setMorphTargets(autoDetectMorphTargets(boneData));
    }
    setDirty(false);
  };

  // ─── Computed ───────────────────────────────────────────────────────────

  const mappedCount = ALL_STANDARD_BONES.filter((b) => mapping[b]).length;
  const totalCount = ALL_STANDARD_BONES.length;
  const requiredMapped = ALL_STANDARD_BONES.filter(
    (b) => REQUIRED_BONES.has(b) && mapping[b],
  ).length;
  const requiredTotal = REQUIRED_BONES.size;

  const mappedBoneValues = useMemo(
    () => new Set(Object.values(mapping)),
    [mapping],
  );

  const toggleGroup = (label: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  const progressPct = totalCount > 0 ? (mappedCount / totalCount) * 100 : 0;
  const progressColor =
    mappedCount > 45
      ? "bg-emerald-500"
      : mappedCount > 25
        ? "bg-amber-500"
        : "bg-red-500";

  return (
    <div className="flex flex-col gap-4">
      {/* Error banner */}
      {error && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-red-400/20 bg-red-950/40 px-3 py-2 text-caption text-red-200">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>
            <X className="h-3 w-3 shrink-0" />
          </button>
        </div>
      )}

      {/* Model picker */}
      <div className="rounded-2xl border border-white/10 bg-slate-900/80 p-4">
        <div>
          <span className="mb-1.5 block text-caption font-medium text-white/60">
            Select Model
          </span>
          <Select
            value={selectedModel}
            onChange={setSelectedModel}
            options={modelOptions}
            placeholder="Choose a model…"
          />
        </div>
      </div>

      {/* Loading */}
      {loading && (
        <div className="flex items-center justify-center gap-2 py-8 text-white/40">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span className="text-body">Loading model bones…</span>
        </div>
      )}

      {/* Main content */}
      {boneData && !loading && (
        <>
          {/* Status bar */}
          <div className="rounded-2xl border border-white/10 bg-slate-900/80 p-4">
            <div className="flex flex-wrap items-center gap-3">
              {/* Model type badge */}
              <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-caption font-medium text-white/60">
                {boneData.modelType.toUpperCase()}
              </span>

              {/* Rig type badge */}
              <span
                className={`rounded-md border px-2 py-0.5 text-caption font-medium ${rigTypeBadge(boneData.rigType)}`}
              >
                {boneData.rigType}
              </span>

              {/* Bone count */}
              <span className="text-caption text-white/40">
                {boneData.allBoneNames.length} bones in model
              </span>

              {/* VRM indicator */}
              {isVrm && (
                <span className="rounded-md border border-violet-400/20 bg-violet-500/10 px-2 py-0.5 text-caption text-violet-300">
                  Built-in humanoid mapping (read-only)
                </span>
              )}

              {/* Dirty indicator */}
              {dirty && !isVrm && (
                <span className="rounded-md border border-amber-400/20 bg-amber-500/10 px-2 py-0.5 text-caption text-amber-300">
                  Unsaved changes
                </span>
              )}

              {/* Saved indicator */}
              {savedMapping && !dirty && !isVrm && (
                <span className="rounded-md border border-emerald-400/20 bg-emerald-500/10 px-2 py-0.5 text-caption text-emerald-300">
                  Saved
                </span>
              )}
            </div>

            {/* Progress bar */}
            <div className="mt-3">
              <div className="mb-1 flex items-baseline justify-between">
                <span className="text-caption text-white/50">
                  {mappedCount}/{totalCount} bones mapped
                </span>
                <span className="text-caption text-white/40">
                  {requiredMapped}/{requiredTotal} required
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full rounded-full transition-all ${progressColor}`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {/* Action buttons */}
            <div className="mt-3 flex flex-wrap gap-2">
              {!isVrm && (
                <>
                  <button
                    type="button"
                    onClick={handleAutoMap}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-caption text-white/70 hover:bg-white/10 transition"
                  >
                    <Wand2 className="h-3 w-3" /> Auto-Map
                  </button>
                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-caption text-white/70 hover:bg-white/10 transition"
                  >
                    <X className="h-3 w-3" /> Clear All
                  </button>
                  <button
                    type="button"
                    onClick={handleReset}
                    disabled={!dirty}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-caption text-white/70 hover:bg-white/10 transition disabled:opacity-30"
                  >
                    <RotateCcw className="h-3 w-3" /> Reset
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || !dirty}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-1.5 text-caption font-medium text-emerald-200 hover:bg-emerald-500/20 transition disabled:opacity-30"
              >
                {saving ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Save className="h-3 w-3" />
                )}
                Save
              </button>
            </div>
          </div>

          {/* Morph target mapping — resizable preview + pickers */}
          <ResizableSplitPanel
            left={
              <div className="h-full rounded-2xl border border-white/10 bg-slate-900/80 p-2">
                <ModelPreview modelPath={selectedModel} activeMorphKey={activeMorphKey} />
              </div>
            }
            right={
              <div className="rounded-2xl border border-white/10 bg-slate-900/80 p-4">
                <h3 className="mb-1 text-caption font-semibold text-white/70">
                  Lip Sync & Blink Morph Targets
                </h3>
                <p className="mb-3 text-caption text-white/40">
                  {isVrm
                    ? "VRM models use expressions for lip sync, but you can set a fallback morph target."
                    : "Select which morph targets drive mouth movement and eye blink."}
                  {boneData.allMorphTargets.length === 0 && " This model has no morph targets."}
                </p>

                {boneData.vrmExpressions && boneData.vrmExpressions.length > 0 && (
                  <div className="mb-3 flex flex-wrap gap-1.5">
                    <span className="text-caption text-white/40">VRM Expressions:</span>
                    {boneData.vrmExpressions.map((e) => (
                      <span
                        key={e}
                        className={`rounded-md border px-1.5 py-0.5 text-caption font-mono
                          ${e === "aa" || e === "blink"
                            ? "border-emerald-400/20 bg-emerald-500/10 text-emerald-300"
                            : "border-white/10 bg-white/5 text-white/50"}`}
                      >
                        {e}
                      </span>
                    ))}
                  </div>
                )}

                {boneData.allMorphTargets.length > 0 && (
                  <div className="space-y-2">
                    <MorphTargetPicker
                      label="Mouth Open (lip sync)"
                      value={morphTargets.mouthOpen}
                      morphTargets={boneData.allMorphTargets}
                      onChange={(v) => {
                        setMorphTargets((prev) => ({ ...prev, mouthOpen: v }));
                        setDirty(true);
                      }}
                      testing={activeMorphKey === morphTargets.mouthOpen}
                      onToggleTest={() =>
                        setActiveMorphKey((prev) =>
                          prev === morphTargets.mouthOpen ? null : (morphTargets.mouthOpen ?? null),
                        )
                      }
                    />
                    <MorphTargetPicker
                      label="Blink"
                      value={morphTargets.blink}
                      morphTargets={boneData.allMorphTargets}
                      onChange={(v) => {
                        setMorphTargets((prev) => ({ ...prev, blink: v }));
                        setDirty(true);
                      }}
                      testing={activeMorphKey === morphTargets.blink}
                      onToggleTest={() =>
                        setActiveMorphKey((prev) =>
                          prev === morphTargets.blink ? null : (morphTargets.blink ?? null),
                        )
                      }
                    />
                  </div>
                )}

                {activeMorphKey && (
                  <p className="mt-2 text-caption text-amber-300">
                    Previewing morph on model — toggle the eye icon to stop
                  </p>
                )}
              </div>
            }
          />

          {/* Two-column: mapping table + bone tree */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_320px]">
            {/* Bone mapping table */}
            <div className="rounded-2xl border border-white/10 bg-slate-900/80 p-4">
              <div className="mb-3 grid grid-cols-[1fr_1fr_24px] gap-2 px-2 text-caption font-medium uppercase tracking-wide text-white/30">
                <span>Standard Bone</span>
                <span>Model Bone</span>
                <span />
              </div>

              <div className="space-y-1">
                {STANDARD_BONE_GROUPS.map((group) => {
                  const isGroupCollapsed = collapsedGroups.has(group.label);
                  const groupMapped = group.bones.filter(
                    (b) => mapping[b.mixamoName],
                  ).length;

                  return (
                    <div key={group.label}>
                      {/* Group header */}
                      <button
                        type="button"
                        onClick={() => toggleGroup(group.label)}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/5"
                      >
                        {isGroupCollapsed ? (
                          <ChevronRight className="h-3 w-3 text-white/40" />
                        ) : (
                          <ChevronDown className="h-3 w-3 text-white/40" />
                        )}
                        <span className="text-caption font-semibold text-white/70">
                          {group.label}
                        </span>
                        <span className="text-caption text-white/30">
                          {groupMapped}/{group.bones.length}
                        </span>
                      </button>

                      {/* Group bones */}
                      {!isGroupCollapsed &&
                        group.bones.map((bone) => (
                          <BoneMappingRow
                            key={bone.mixamoName}
                            mixamoName={bone.mixamoName}
                            required={bone.required}
                            mappedTo={mapping[bone.mixamoName]}
                            isVrm={isVrm}
                            allBoneNames={boneData.allBoneNames}
                            isFocused={focusedSlot === bone.mixamoName}
                            onFocus={() => setFocusedSlot(bone.mixamoName)}
                            onChange={(val) =>
                              handleBoneChange(bone.mixamoName, val)
                            }
                          />
                        ))}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Bone hierarchy tree */}
            <div className="rounded-2xl border border-white/10 bg-slate-900/80 p-4">
              <h3 className="mb-2 text-caption font-semibold text-white/70">
                Model Bone Hierarchy
              </h3>
              {focusedSlot && (
                <div className="mb-2 rounded-md border border-cyan-400/20 bg-cyan-500/10 px-2 py-1 text-caption text-cyan-300">
                  Click a bone to assign it to{" "}
                  <strong>{focusedSlot}</strong>
                </div>
              )}
              <BoneTree
                bones={boneData.boneHierarchy}
                mappedBones={mappedBoneValues}
                onBoneClick={handleTreeBoneClick}
                focusedSlot={focusedSlot}
              />
            </div>
          </div>
        </>
      )}

      {/* Empty state */}
      {!selectedModel && !loading && (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center">
          {availableModels.length === 0 ? (
            <div className="flex flex-col items-center gap-3">
              <p className="text-body text-white/60">
                No avatar models are installed yet. Add a model file to this install&apos;s avatar assets, then retry.
              </p>
              <button
                type="button"
                onClick={() => void fetchModels()}
                className="min-h-11 rounded-md border border-white/15 px-4 text-body text-white/70 hover:bg-white/5"
              >
                Retry
              </button>
            </div>
          ) : (
            <p className="text-body text-white/40">
              Select a model above to inspect its bone mappings.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
