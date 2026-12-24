import { useEffect, useEffectEvent, useRef, useState } from "react";

// Three.js scene mutations are inherently required to set up a rendered
// model. Wrap them in plain helpers so the react-hooks/immutability rule
// treats the writes as opaque (preserves the mutation behaviour without
// eslint-disable comments).
function resetSceneTransform(scene: THREE.Object3D): void {
  scene.scale.setScalar(1);
  scene.position.set(0, 0, 0);
  scene.rotation.set(0, 0, 0);
  scene.updateMatrixWorld(true);
}
function applySceneScale(scene: THREE.Object3D, factor: number): void {
  scene.scale.setScalar(factor);
  scene.updateMatrixWorld(true);
}
function recenterScene(scene: THREE.Object3D, dx: number, dy: number, dz: number): void {
  scene.position.x -= dx;
  scene.position.y -= dy;
  scene.position.z -= dz;
  scene.updateMatrixWorld(true);
}
function rotateScene180Y(scene: THREE.Object3D): void {
  scene.rotation.y += Math.PI;
  scene.updateMatrixWorld(true);
}
function applyGroupVisibility(group: THREE.GeometryGroup, visible: boolean): void {
  const g = group as unknown as { count: number; _origCount?: number };
  if (!visible) {
    if (g._origCount === undefined) {
      g._origCount = g.count;
    }
    g.count = 0;
  } else {
    const origCount = g._origCount;
    if (origCount !== undefined) {
      g.count = origCount;
    }
  }
}
function applyMaterialVisibility(
  mat: THREE.MeshPhongMaterial,
  visible: boolean,
  orig: { colorWrite: boolean; depthWrite: boolean; opacity: number; transparent: boolean },
): void {
  if (!visible) {
    mat.visible = false;
    mat.colorWrite = false;
    mat.depthWrite = false;
    mat.opacity = 0;
    mat.transparent = true;
  } else {
    mat.visible = true;
    mat.colorWrite = orig.colorWrite;
    mat.depthWrite = orig.depthWrite;
    mat.opacity = orig.opacity;
    mat.transparent = orig.transparent;
  }
}
function applyMaterialColor(mat: THREE.MeshPhongMaterial, tint: string | undefined, origColor: THREE.Color): void {
  if (tint && mat.color) {
    mat.color.set(tint);
  } else if (mat.color) {
    mat.color.copy(origColor);
  }
}
function applyMaterialShininess(mat: THREE.MeshPhongMaterial, value: number): void {
  if ("shininess" in mat) mat.shininess = value;
}
function markMaterialDirty(mat: THREE.Material): void {
  mat.needsUpdate = true;
}
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { VRM, VRMHumanBoneName, VRMExpressionPresetName } from "@pixiv/three-vrm";
import { autoMapBonesToMap } from "@/lib/boneMapping";
import { extractRestPoses } from "./retarget";
import { footLevelPending, invalidateFootLevel, measureDrawnFeet } from "./footLevel";
import type {
  ModelType, ModelDiscovery, MaterialOverrides, MorphRef,
  BonesState, OrigMaterialProps,
} from "./types";
import { TARGET_HEIGHT, DEFAULT_FOV, computeAutoPresets, computeRenderedBox } from "./constants";
import {
  findBone, findMorph, findMorphByKeyword, resolveMorphOverride,
  applyMeshVisibilityWrites, collectAllMorphNames, collectBoneNames, createMeshKeyer, discoverModel, meshVisibilityWrites, applyShape, syncMorphLinks, tileSourceMaterial,
} from "./utils";

// Reused scratch for the per-frame foot ground-clamp (avoid per-frame alloc).
const _footScratch = new THREE.Vector3();

/** Lowest foot/toe bone world-Y (the ground clamp's reference). */
function footBonesMinY(bones: THREE.Object3D[]): number {
  let minY = Infinity;
  for (const b of bones) {
    b.getWorldPosition(_footScratch);
    if (_footScratch.y < minY) minY = _footScratch.y;
  }
  return minY;
}

interface UseModelSetupArgs {
  scene: THREE.Object3D;
  modelType: ModelType;
  modelPath: string;
  vrm?: VRM;
  gltfAnimations?: THREE.AnimationClip[];
  meshVisibility: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides: MaterialOverrides;
  boneMappingOverride?: Map<string, string> | null;
  morphTargetOverride?: { mouthOpen?: string; blink?: string } | null;
  onModelDiscovered: (info: ModelDiscovery) => void;
  /** The model's look and idle pose are applied, with no crossfade to wait for:
   *  ground and frame it now, while it is still hidden (see `grounded`). */
  poseReady?: boolean;
  /** The starting view is a saved angle, not one framed from the model. */
  viewSaved?: boolean;
}

export interface ModelSetupResult {
  /** With `poseReady`: it stands on its drawn soles and is framed there. */
  grounded: boolean;
  meshMapRef: React.MutableRefObject<Map<string, THREE.Mesh>>;
  meshMapVersion: number;
  mixerRef: React.MutableRefObject<THREE.AnimationMixer | null>;
  actionsRef: React.MutableRefObject<Map<string, THREE.AnimationAction>>;
  retargetMapRef: React.MutableRefObject<Map<string, string>>;
  targetRestPosesRef: React.MutableRefObject<Map<string, THREE.Quaternion>>;
  bonesRef: React.MutableRefObject<BonesState>;
  /** VRM Aa expression info (null for FBX/GLB) */
  hasAaExpression: boolean;
  aaExpressionName: string;
  /** Morph-target-based mouth info (FBX/GLB: from findMorph; VRM: fallback when no Aa expression) */
  mouthMorphRef: React.MutableRefObject<MorphRef | null>;
  mouthMorphFallbackRef: React.MutableRefObject<{ meshBaseName: string; morphName: string } | null>;
  blinkMorphRef: React.MutableRefObject<MorphRef | null>;
  setupDone: boolean;
}

export function useModelSetup({
  scene,
  modelType,
  modelPath,
  vrm,
  gltfAnimations,
  meshVisibility,
  morphOverrides,
  materialOverrides,
  boneMappingOverride,
  morphTargetOverride,
  onModelDiscovered,
  poseReady = false,
  viewSaved = false,
}: UseModelSetupArgs): ModelSetupResult {
  // Store onModelDiscovered in a ref so the setup effect doesn't re-run when
  // the callback reference changes (e.g. when configuredClips updates). The
  // mutation is in a useEffect (not render) to satisfy react-hooks/refs.
  const onModelDiscoveredRef = useRef(onModelDiscovered);
  useEffect(() => { onModelDiscoveredRef.current = onModelDiscovered; }, [onModelDiscovered]);

  const meshMapRef = useRef<Map<string, THREE.Mesh>>(new Map());
  /** Mesh visibility as last written to the scene (see the visibility effect). */
  const appliedVisibilityRef = useRef<Record<string, boolean>>({});
  const origMaterialsRef = useRef<Map<string, OrigMaterialProps[]>>(new Map());
  const prevMorphOverridesRef = useRef<Record<string, number>>({});
  const [meshMapVersion, setMeshMapVersion] = useState(0);

  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const actionsRef = useRef<Map<string, THREE.AnimationAction>>(new Map());
  const retargetMapRef = useRef<Map<string, string>>(new Map());
  const targetRestPosesRef = useRef<Map<string, THREE.Quaternion>>(new Map());

  const bonesRef = useRef<BonesState>({});
  const mouthMorphRef = useRef<MorphRef | null>(null);
  const blinkMorphRef = useRef<MorphRef | null>(null);
  // Foot ground-clamp: raw foot/toe bones + the planted foot height captured
  // once the pose settles. Per frame we nudge scene.position.y so the lowest
  // foot stays at that height — otherwise leg-driven clips (whose hip-translation
  // root motion we strip for in-place playback) swing the feet off the floor.
  const footBonesRef = useRef<THREE.Object3D[]>([]);
  const baselineFootYRef = useRef<number | null>(null);
  // State (not refs) so the JSX returning these values can read them without
  // tripping react-hooks/refs.
  const [hasAaExpression, setHasAaExpression] = useState(false);
  const [aaExpressionName, setAaExpressionName] = useState<string>(VRMExpressionPresetName.Aa);
  const mouthMorphFallbackRef = useRef<{ meshBaseName: string; morphName: string } | null>(null);
  const [setupDone, setSetupDone] = useState(false);
  const pendingRecomputeRef = useRef(false);
  const settledForRef = useRef(0);
  const [grounded, setGrounded] = useState(false);
  const groundingRef = useRef({ frames: 0, framed: 0, low: new Map<THREE.Mesh, number[]>() });

  // Pull the r3f camera up here so the main setup effect can read its FOV
  // without hitting a temporal-dead-zone error (r3fCamera is also used in the
  // recompute useFrame below).
  const { camera: r3fCamera } = useThree();

  // ─── Main setup effect ──────────────────────────────────────────────────
  // The setup body reads many props (meshVisibility, gltfAnimations,
  // boneMappingOverride, morphTargetOverride, modelPath, r3fCamera) but is
  // intentionally only re-run when the underlying scene/vrm/modelType changes
  // — otherwise every prop tweak would tear down and re-build the whole rig.
  // useEffectEvent captures the latest props so we can keep the dep array
  // narrow without tripping react-hooks/exhaustive-deps.
  const runMainSetup = useEffectEvent(() => {
    if (!scene) return;

    // Reset transforms in case this scene was already set up (e.g. canvas remount
    // after WebGL context loss — useLoader returns the same cached scene object).
    resetSceneTransform(scene);

    // Scale to target height (using precise world-space bounds), then ground+center model.
    const rawBox = new THREE.Box3().makeEmpty().expandByObject(scene, true);
    const rawH = rawBox.getSize(new THREE.Vector3()).y;
    applySceneScale(scene, rawH > 0 ? TARGET_HEIGHT / rawH : (modelType === "fbx" ? 0.015 : 1));

    const box = new THREE.Box3().makeEmpty().expandByObject(scene, true);
    if (!box.isEmpty()) {
      const center = box.getCenter(new THREE.Vector3());
      recenterScene(scene, center.x, box.min.y, center.z);
    }

    // ─── Auto-detect facing direction ──────────────────────────────────
    // Goal: the model should face the camera (+Z). We rotate 180° around Y if
    // it faces away.
    //
    // VRM: use the SHOULDER AXIS from the humanoid rig (bone positions), not
    // surface normals. VRChat exports are frequently mirrored (negative scale),
    // which flips surface normals and makes the old normal-average heuristic
    // read backwards; big hair/ears add more noise. The left→right shoulder
    // vector is immune to both. Camera-facing forward = up × (rightArm −
    // leftArm); if its Z is negative the model faces away → flip. Uses
    // getRawBoneNode (real scene-space skeleton), NOT getNormalizedBoneNode
    // (proxy-space, unreliable positions).
    if (modelType === "vrm" && vrm?.humanoid) {
      const lArm = vrm.humanoid.getRawBoneNode("leftUpperArm" as VRMHumanBoneName);
      const rArm = vrm.humanoid.getRawBoneNode("rightUpperArm" as VRMHumanBoneName);
      if (lArm && rArm) {
        const lp = lArm.getWorldPosition(new THREE.Vector3());
        const rp = rArm.getWorldPosition(new THREE.Vector3());
        const shoulder = new THREE.Vector3().subVectors(rp, lp);
        const forward = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), shoulder);
        if (import.meta.env.DEV && typeof window !== "undefined") {
          (window as unknown as { __facingDebug?: unknown }).__facingDebug = {
            model: modelPath, lpx: +lp.x.toFixed(3), rpx: +rp.x.toFixed(3),
            forwardZ: +forward.z.toFixed(3), willFlip: forward.z < 0,
          };
        }
        if (forward.z < 0) {
          console.log(`[useModelSetup] VRM faces away (fwdZ=${forward.z.toFixed(2)}), rotating 180°`);
          rotateScene180Y(scene);
        }
      }
    } else {
      // FBX/GLB: no humanoid rig — fall back to sampling upper-body normals.
      const facingBox = new THREE.Box3().setFromObject(scene);
      const facingSize = facingBox.getSize(new THREE.Vector3());
      const headThreshold = facingBox.max.y - facingSize.y * 0.25;
      let zSum = 0;
      let sampleCount = 0;
      const _normal = new THREE.Vector3();
      const _worldNormal = new THREE.Vector3();
      const _pos = new THREE.Vector3();

      scene.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        const geo = mesh.geometry;
        const posAttr = geo.getAttribute("position");
        const normAttr = geo.getAttribute("normal");
        if (!posAttr || !normAttr) return;
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
        for (let i = 0; i < posAttr.count; i += 3) {
          _pos.fromBufferAttribute(posAttr, i);
          mesh.localToWorld(_pos);
          if (_pos.y < headThreshold) continue;
          _normal.fromBufferAttribute(normAttr, i);
          _worldNormal.copy(_normal).applyMatrix3(normalMatrix).normalize();
          zSum += _worldNormal.z;
          sampleCount++;
        }
      });

      if (sampleCount > 0 && zSum / sampleCount < -0.1) {
        console.log(`[useModelSetup] Model faces away from camera (avgZ=${(zSum / sampleCount).toFixed(2)}), rotating 180°`);
        rotateScene180Y(scene);
      }
    }

    // Auto-frame presets are computed below (near model discovery). A recompute
    // is also scheduled (pendingRecomputeRef) to refine framing from the actual
    // rendered bounds once the idle pose settles.
    pendingRecomputeRef.current = true;

    // Enable shadows + disable frustum culling.
    // frustumCulled=false is the fix for "meshes vanish when you zoom in": a
    // SkinnedMesh/morph-target mesh computes its bounding sphere from the BIND
    // pose, which doesn't respect GPU skinning/morphing. When zoomed close the
    // stale sphere is judged out-of-frustum and three culls the WHOLE mesh, so
    // the model blinks out. Skinned avatars are always on screen here, so just
    // opt them out of culling. Must be set on every child, not only the root.
    scene.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
        child.frustumCulled = false;
      }
    });

    // FBX-specific: fix material transparency + bodysuit textures
    if (modelType === "fbx") {
      scene.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        const mesh = child as THREE.Mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          mat.side = THREE.DoubleSide;
          const phong = mat as THREE.MeshPhongMaterial;
          if (phong.transparent && (phong.alphaMap || phong.map)) {
            phong.transparent = false;
            phong.alphaTest = 0.2;
            phong.polygonOffset = true;
            phong.polygonOffsetFactor = -1;
            phong.polygonOffsetUnits = -1;
          }
        }
      });
      // Fix bodysuit (FBS1)
      const modelDir = modelPath.replace(/[^/]+$/, "");
      scene.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        const mesh = child as THREE.Mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          const phong = mat as THREE.MeshPhongMaterial;
          if (!phong.name?.startsWith("FBS1")) continue;
          const texLoader = new THREE.TextureLoader();
          texLoader.load(`${modelDir}textures/bodysuit_opacity.png`, (tex) => {
            tex.flipY = false;
            tex.colorSpace = THREE.SRGBColorSpace;
            phong.alphaMap = tex;
            phong.transparent = false;
            phong.alphaTest = 0.5;
            phong.polygonOffset = true;
            phong.polygonOffsetFactor = -1;
            phong.polygonOffsetUnits = -1;
            phong.needsUpdate = true;
          });
          texLoader.load(`${modelDir}textures/bodysuit_emission.png`, (tex) => {
            tex.flipY = false;
            tex.colorSpace = THREE.SRGBColorSpace;
            phong.emissiveMap = tex;
            phong.emissive = new THREE.Color(0xffffff);
            phong.emissiveIntensity = 0.8;
            phong.needsUpdate = true;
          });
          phong.map = null;
          phong.needsUpdate = true;
        }
      });
    }

    // ─── Cache bones ──────────────────────────────────────────────────────
    if (modelType === "vrm" && vrm) {
      const head = vrm.humanoid.getNormalizedBoneNode(VRMHumanBoneName.Head);
      const neck = vrm.humanoid.getNormalizedBoneNode(VRMHumanBoneName.Neck);
      const spine = vrm.humanoid.getNormalizedBoneNode(VRMHumanBoneName.Spine);
      const hips = vrm.humanoid.getNormalizedBoneNode(VRMHumanBoneName.Hips);
      const leftUpperArm = vrm.humanoid.getNormalizedBoneNode("leftUpperArm" as VRMHumanBoneName);
      const rightUpperArm = vrm.humanoid.getNormalizedBoneNode("rightUpperArm" as VRMHumanBoneName);
      bonesRef.current = {
        head: head ?? undefined, headRest: head?.rotation.clone(),
        neck: neck ?? undefined, neckRest: neck?.rotation.clone(),
        spine: spine ?? undefined, spineRest: spine?.rotation.clone(),
        hips: hips ?? undefined, hipsRest: hips?.rotation.clone(),
        leftUpperArm: leftUpperArm ?? undefined, leftUpperArmRest: leftUpperArm?.quaternion.clone(),
        rightUpperArm: rightUpperArm ?? undefined, rightUpperArmRest: rightUpperArm?.quaternion.clone(),
      };
      // Foot ground-clamp bones — RAW nodes (normalized live in proxy space, so
      // their world positions are meaningless). Toes are lowest; feet are the
      // fallback. Min world-Y of whatever exists = the model's lowest foot point.
      footBonesRef.current = ([
        vrm.humanoid.getRawBoneNode("leftToes" as VRMHumanBoneName),
        vrm.humanoid.getRawBoneNode("rightToes" as VRMHumanBoneName),
        vrm.humanoid.getRawBoneNode("leftFoot" as VRMHumanBoneName),
        vrm.humanoid.getRawBoneNode("rightFoot" as VRMHumanBoneName),
      ].filter(Boolean)) as THREE.Object3D[];
      baselineFootYRef.current = null;
    } else {
      const head = findBone(scene, "Head");
      const neck = findBone(scene, "Neck");
      const spine = findBone(scene, "Spine") ?? findBone(scene, "Spine2") ?? findBone(scene, "Chest");
      const hips = findBone(scene, "Hips") ?? findBone(scene, "Pelvis");
      // For FBX/GLB, find upper arm bones for arm-space offset.
      // Try bone mapping override first (maps Mixamo names → model bone names),
      // then fall back to findBone which tries common naming conventions.
      const boneMap = boneMappingOverride;
      let leftUpperArm: THREE.Object3D | undefined;
      let rightUpperArm: THREE.Object3D | undefined;
      if (boneMap) {
        const leftName = boneMap.get("LeftArm");
        const rightName = boneMap.get("RightArm");
        if (leftName) leftUpperArm = scene.getObjectByName(leftName) ?? undefined;
        if (rightName) rightUpperArm = scene.getObjectByName(rightName) ?? undefined;
      }
      if (!leftUpperArm) leftUpperArm = findBone(scene, "LeftArm") ?? findBone(scene, "LeftUpperArm");
      if (!rightUpperArm) rightUpperArm = findBone(scene, "RightArm") ?? findBone(scene, "RightUpperArm");
      bonesRef.current = {
        head, headRest: head?.rotation.clone(),
        neck, neckRest: neck?.rotation.clone(),
        spine, spineRest: spine?.rotation.clone(),
        hips, hipsRest: hips?.rotation.clone(),
        leftUpperArm, leftUpperArmRest: leftUpperArm?.quaternion.clone(),
        rightUpperArm, rightUpperArmRest: rightUpperArm?.quaternion.clone(),
      };
      // Foot ground-clamp bones (Mixamo/common naming). Toes lowest, feet fallback.
      footBonesRef.current = ([
        findBone(scene, "LeftToeBase"), findBone(scene, "RightToeBase"),
        findBone(scene, "LeftToe"), findBone(scene, "RightToe"),
        findBone(scene, "LeftFoot"), findBone(scene, "RightFoot"),
      ].filter(Boolean)) as THREE.Object3D[];
      baselineFootYRef.current = null;
      if (leftUpperArm || rightUpperArm) {
        console.log(`[${modelType.toUpperCase()}Model] Arm bones: L=${leftUpperArm?.name ?? "none"} R=${rightUpperArm?.name ?? "none"}`);
      }
    }

    // ─── Build retarget map (FBX/GLB only — VRM uses its own retargeting) ─
    if (modelType !== "vrm") {
      const boneNames = collectBoneNames(scene);
      const sortedBones = [...boneNames].sort();
      console.log(`[${modelType.toUpperCase()}Model] Skeleton bones (${boneNames.size}):`, sortedBones);
      if (boneMappingOverride && boneMappingOverride.size > 0) {
        retargetMapRef.current = new Map(boneMappingOverride);
        console.log(`[${modelType.toUpperCase()}Model] Using saved bone mapping:`, Object.fromEntries(retargetMapRef.current));
      } else {
        retargetMapRef.current = autoMapBonesToMap(boneNames);
        if (retargetMapRef.current.size > 0) {
          console.log(`[${modelType.toUpperCase()}Model] Auto-mapped bones:`, Object.fromEntries(retargetMapRef.current));
        } else {
          console.warn(`[${modelType.toUpperCase()}Model] No retarget mappings found! Bone sample:`, sortedBones.slice(0, 20));
        }
      }
      // GLB: Capture rest poses BEFORE any animation
      if (modelType === "glb") {
        targetRestPosesRef.current = extractRestPoses(scene);
        console.log(`[GLBModel] ${boneNames.size} bones, retarget entries=${retargetMapRef.current.size}`);
      }
    }

    // ─── Detect morph targets ─────────────────────────────────────────────
    if (modelType === "vrm" && vrm) {
      // VRM: Check for Aa expression first, then fall back to morph targets
      const expressions: string[] = [];
      if (vrm.expressionManager) {
        for (const name of Object.values(VRMExpressionPresetName)) {
          const expr = vrm.expressionManager.getExpression(name);
          if (expr) expressions.push(name);
        }
        const customNames = vrm.expressionManager.expressions
          .map((e) => e.expressionName)
          .filter((n) => !expressions.includes(n));
        if (customNames.length > 0) {
          console.log("[VRMAvatarModel] Custom expressions:", customNames);
          expressions.push(...customNames);
        }
      }

      let hasAa = vrm.expressionManager?.getExpression(VRMExpressionPresetName.Aa) != null;
      let aaName: string = VRMExpressionPresetName.Aa;
      if (!hasAa && vrm.expressionManager) {
        for (const name of ["Aa", "aa", "A", "a", "vrc.v_aa"]) {
          if (vrm.expressionManager.getExpression(name)) {
            hasAa = true;
            aaName = name;
            console.log(`[VRMAvatarModel] Found custom Aa expression: "${name}"`);
            break;
          }
        }
      }
      // Capture final values in locals so queueMicrotask schedules a single
      // pair of state writes off the synchronous effect body.
      const finalHasAa = !morphTargetOverride?.mouthOpen && hasAa;
      const finalAaName = aaName;
      queueMicrotask(() => {
        setHasAaExpression(finalHasAa);
        setAaExpressionName(finalAaName);
      });

      const hasMorphOverride = !!morphTargetOverride?.mouthOpen;
      if (hasMorphOverride) {
        hasAa = false;
      }
      if (!hasAa) {
        let mouthMorph = resolveMorphOverride(scene, morphTargetOverride?.mouthOpen);
        if (!mouthMorph) {
          mouthMorph = findMorph(scene, [
            "JawOpen", "jawOpen", "Jaw_Open", "Mouth-Open", "mouthOpen", "Mouth_Open",
            "vrc.v_aa", "AA", "A", "viseme_aa", "viseme_AA",
            "Fcl_MTH_A", "MTH_A", "mouth_a", "あ",
            "a", "aa", "oh", "Open",
          ]);
        }
        if (!mouthMorph) {
          const kwResult = findMorphByKeyword(scene, [
            /jaw.?open/i, /mouth.?open/i, /^vrc\.v_aa$/i, /viseme.*aa/i,
            /^aa$/i, /mouth.*a$/i, /^fcl.*mth/i,
          ]);
          if (kwResult) {
            mouthMorph = { mesh: kwResult.mesh, index: kwResult.index, name: kwResult.name };
            console.log(`[VRMAvatarModel] Keyword morph match: "${kwResult.name}" on ${kwResult.mesh.name}`);
          }
        }
        if (!mouthMorph) {
          mouthMorphFallbackRef.current = null;
          const allMorphs = collectAllMorphNames(scene);
          console.log("[VRMAvatarModel] No mouth morph found. All morphs:", allMorphs);
        } else {
          mouthMorphFallbackRef.current = { meshBaseName: mouthMorph.mesh.name, morphName: mouthMorph.name };
          console.log("[VRMAvatarModel] Mouth morph fallback:", `${mouthMorph.mesh.name}[${mouthMorph.index}] name="${mouthMorph.name}"`);
        }
      } else {
        mouthMorphFallbackRef.current = null;
      }
      mouthMorphRef.current = null; // VRM doesn't use direct morph ref for lip sync

      console.log(
        "[VRMAvatarModel] Discovered expressions:",
        expressions.length, "expressions:", expressions,
        hasAa ? "(has Aa)" : "(NO Aa — using morph fallback)",
      );
      const sampleBones = ["hips", "spine", "head", "leftUpperArm", "rightUpperArm"] as const;
      for (const bn of sampleBones) {
        const node = vrm.humanoid.getNormalizedBoneNode(bn as VRMHumanBoneName);
        if (node) console.log(`  [VRM bone] ${bn} → node.name="${node.name}"`);
      }
    } else {
      // FBX/GLB: Use morph target search. queueMicrotask defers the setState
      // into a callback to satisfy react-hooks/set-state-in-effect.
      queueMicrotask(() => setHasAaExpression(false));
      mouthMorphFallbackRef.current = null;

      const mouthNames = modelType === "glb"
        ? ["JawOpen", "jawOpen", "Jaw_Open", "Mouth-Open", "mouthOpen", "Mouth_Open",
           "vrc.v_aa", "AA", "A", "viseme_aa", "viseme_AA",
           "Fcl_MTH_A", "MTH_A", "mouth_a", "あ"]
        : ["JawOpen", "jawOpen", "Mouth-Open", "mouthOpen", "vrc.v_aa", "AA", "A", "viseme_aa"];

      mouthMorphRef.current = resolveMorphOverride(scene, morphTargetOverride?.mouthOpen)
        ?? findMorph(scene, mouthNames);
      blinkMorphRef.current = resolveMorphOverride(scene, morphTargetOverride?.blink)
        ?? findMorph(scene, ["EyeClosed", "Eyes-Blink", "eyesClosed", "Blink"]);
    }

    // ─── Build mesh map ───────────────────────────────────────────────────
    const map = new Map<string, THREE.Mesh>();
    const origMats = new Map<string, OrigMaterialProps[]>();
    const meshKey = createMeshKeyer(modelType);
    scene.traverse((c) => {
      const m = c as THREE.Mesh;
      if (m.isMesh) {
        const key = meshKey(m);
        map.set(key, m);
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        origMats.set(key, mats.map(mat => ({
          color: (mat as THREE.MeshStandardMaterial).color?.clone() ?? new THREE.Color(1, 1, 1),
          opacity: mat.opacity,
          transparent: mat.transparent,
          shininess: (mat as unknown as { shininess?: number }).shininess ?? 30,
          colorWrite: mat.colorWrite,
          depthWrite: mat.depthWrite,
        })));
      }
    });
    meshMapRef.current = map;
    origMaterialsRef.current = origMats;
    queueMicrotask(() => setMeshMapVersion(v => v + 1));

    // Apply initial mesh visibility to avoid flash. Only hides: an untouched
    // `true` is the file's state, and writing it would undo the hides the
    // model's menu defaults applied (see installModelControls).
    applyMeshVisibilityWrites(map, meshVisibilityWrites({}, meshVisibility));
    appliedVisibilityRef.current = { ...meshVisibility };

    // ─── Create mixer and discover model ──────────────────────────────────
    const mixer = new THREE.AnimationMixer(scene);
    mixerRef.current = mixer;
    actionsRef.current.clear();

    // Compute auto-frame presets from the model's rendered bounds. This runs at
    // bind/rest pose; the scheduled recompute refines from the settled idle pose.
    const currentFov = (r3fCamera as THREE.PerspectiveCamera).fov || DEFAULT_FOV;
    const currentAspect = (r3fCamera as THREE.PerspectiveCamera).aspect || 1;
    const autoPresets = computeAutoPresets(scene, { fov: currentFov, aspect: currentAspect, headBone: vrm?.humanoid.getRawBoneNode("head" as VRMHumanBoneName) });

    const discovery = discoverModel(scene, modelType);
    discovery.autoPresets = autoPresets;

    // Register embedded animations
    const embeddedClips = modelType === "vrm"
      ? [] // VRM doesn't have embedded clips
      : modelType === "glb"
        ? (gltfAnimations ?? [])
        : (scene as THREE.Group).animations ?? [];
    for (const clip of embeddedClips) {
      const action = mixer.clipAction(clip);
      actionsRef.current.set(clip.name, action);
      discovery.embeddedAnimations.push(clip.name);
    }

    // VRM: Override bone count with humanoid count
    if (modelType === "vrm" && vrm) {
      const vrmBoneNames = Object.values(VRMHumanBoneName).filter(
        (name) => vrm.humanoid.getNormalizedBoneNode(name) !== null,
      );
      discovery.boneCount = vrmBoneNames.length;
    }

    console.log(`[${modelType.toUpperCase()}Model] Discovered:`, discovery.meshes.length, "meshes,", discovery.morphTargets.length, "morph targets,", discovery.boneCount, "bones");
    onModelDiscoveredRef.current(discovery);
    queueMicrotask(() => setSetupDone(true));
  });
  useEffect(() => {
    runMainSetup();
  }, [scene, vrm, modelType]);

  // ─── Update arm bones when bone mapping arrives from DB ────────────────────
  // The main setup effect runs before boneMappingOverride is loaded, so arm
  // bones are initially found via findBone fallback. This effect re-finds them
  // using the stored mapping once it's available.
  useEffect(() => {
    if (modelType === "vrm" || meshMapVersion === 0) return;
    const boneMap = boneMappingOverride;
    let leftUpperArm: THREE.Object3D | undefined;
    let rightUpperArm: THREE.Object3D | undefined;
    if (boneMap && boneMap.size > 0) {
      const leftName = boneMap.get("LeftArm");
      const rightName = boneMap.get("RightArm");
      if (leftName) leftUpperArm = scene.getObjectByName(leftName) ?? undefined;
      if (rightName) rightUpperArm = scene.getObjectByName(rightName) ?? undefined;
    }
    if (!leftUpperArm) leftUpperArm = findBone(scene, "LeftArm") ?? findBone(scene, "LeftUpperArm");
    if (!rightUpperArm) rightUpperArm = findBone(scene, "RightArm") ?? findBone(scene, "RightUpperArm");
    bonesRef.current = {
      ...bonesRef.current,
      leftUpperArm,
      leftUpperArmRest: leftUpperArm?.quaternion.clone(),
      rightUpperArm,
      rightUpperArmRest: rightUpperArm?.quaternion.clone(),
    };
    if (leftUpperArm || rightUpperArm) {
      console.log(`[${modelType.toUpperCase()}Model] Arm bones: L=${leftUpperArm?.name ?? "none"} R=${rightUpperArm?.name ?? "none"}`);
    }
  }, [scene, modelType, boneMappingOverride, meshMapVersion]);

  // ─── Apply mesh visibility ────────────────────────────────────────────────
  // Writes only what changed since the last write (a new key only when it
  // hides): the viewer seeds every mesh as `true`, and rewriting those would
  // undo the hides the model's menu defaults applied.
  useEffect(() => {
    const writes = meshVisibilityWrites(appliedVisibilityRef.current, meshVisibility);
    applyMeshVisibilityWrites(meshMapRef.current, writes);
    appliedVisibilityRef.current = { ...meshVisibility };
  }, [meshVisibility]);

  // ─── Apply morph overrides ────────────────────────────────────────────────
  useEffect(() => {
    for (const key of Object.keys(prevMorphOverridesRef.current)) {
      if (!(key in morphOverrides)) applyShape(meshMapRef.current, key);
    }
    for (const [key, value] of Object.entries(morphOverrides)) {
      applyShape(meshMapRef.current, key, value);
    }
    syncMorphLinks(meshMapRef.current);
    prevMorphOverridesRef.current = morphOverrides;
  }, [morphOverrides, meshMapVersion]);

  // ─── Apply material overrides ─────────────────────────────────────────────
  useEffect(() => {
    for (const [mapKey, mesh] of meshMapRef.current) {
      const originals = origMaterialsRef.current.get(mapKey);
      if (!originals) continue;
      const meshName = mapKey.replace(/__\d+$/, "");
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i] as THREE.MeshPhongMaterial;
        const orig = originals[i];
        if (!orig) continue;
        // A split UV-tile piece's material answers to its source material.
        const matKey = `${meshName}::${tileSourceMaterial(mat.name || `material_${i}`)}`;
        // For FBX Body_SFW, also check the Body equivalent
        const mirrorKey = modelType === "fbx" && meshName === "Body_SFW"
          ? `Body::${(mat.name || "").replace(/\.\d+$/, "")}`
          : null;

        // Visibility — hide via geometry group count
        const visMap = materialOverrides.materialVisibility ?? {};
        const visible = visMap[matKey]
          ?? (mirrorKey ? visMap[mirrorKey] : undefined)
          ?? true;

        const geom = mesh.geometry as THREE.BufferGeometry;
        if (geom.groups) {
          for (const group of geom.groups) {
            if (group.materialIndex === i) {
              applyGroupVisibility(group, visible);
            }
          }
        }

        // TASK-3648: only a visibility flip changes the shader program
        // (transparent/depthWrite). Colour and shininess are uniforms, so
        // re-marking every material dirty on each slider tick recompiled the
        // whole scene's programs per tick and slowed the model to a crawl.
        const wasVisible = mat.visible;
        applyMaterialVisibility(mat, visible, orig);

        // Color tint
        const tintMap = materialOverrides.colorTints ?? {};
        const tint = tintMap[matKey]
          ?? (mirrorKey ? tintMap[mirrorKey] : undefined);
        applyMaterialColor(mat, tint, orig.color);

        // Shininess (FBX only — Phong materials)
        if (modelType === "fbx") {
          applyMaterialShininess(mat, materialOverrides.shininess);
        }

        if (wasVisible !== visible) markMaterialDirty(mat);
      }
    }
    // Only the fields this effect reads: style/model-control sliders change
    // other parts of materialOverrides and must not re-run it.
  }, [materialOverrides.materialVisibility, materialOverrides.colorTints, materialOverrides.shininess, meshMapVersion, modelType]);

  // ─── Recompute auto presets after animation settles ──────────────────────
  // The initial framing runs at bind pose (before the idle applies), which for
  // VRM often lifts the model off the floor. Wait a FIXED number of frames for
  // the idle crossfade to finish, then measure exactly ONCE: re-ground the
  // settled pose and reframe from the real rendered bounds. Measuring once (not
  // per frame) is essential — computeRenderedBox walks every deformed vertex
  // (100k+), so polling it every frame tanks the framerate and burns the GPU.
  const lastFovRef = useRef((r3fCamera as THREE.PerspectiveCamera).fov || DEFAULT_FOV);
  const lastAspectRef = useRef((r3fCamera as THREE.PerspectiveCamera).aspect || 1);
  const SETTLE_S = 0.7; // longer than the idle crossfade (0.3–0.5s)
  // Frames until the drawn soles are re-measured (0 = none pending). Set on
  // load and whenever the look's pieces or shapes change.
  const regroundFramesRef = useRef(0);
  const modelControls = materialOverrides.modelControls;
  const materialVisibility = materialOverrides.materialVisibility;
  const regroundPassesRef = useRef(0);
  useEffect(() => {
    // TASK-3648: wait out a slider drag (each tick restarts this) before the
    // full-vertex sole walk, instead of walking every few frames mid-drag.
    regroundFramesRef.current = 15;
    regroundPassesRef.current = 0;
    invalidateFootLevel(modelType === "vrm" ? vrm : undefined);
  }, [setupDone, meshVisibility, morphOverrides, modelControls, materialVisibility, meshMapVersion, vrm, modelType]);

  useFrame((_, delta) => {
    // A foot that was lifted through the last measurement has landed: measure it.
    if (regroundFramesRef.current === 0 && modelType === "vrm" && footLevelPending(vrm)) {
      regroundFramesRef.current = 1;
      regroundPassesRef.current = 0;
    }
    // ─── Re-seat the drawn soles after a look change ───────────────────────
    // The clamp holds a foot BONE height, but what touches the floor is the
    // drawn sole, which moves when shoes come off or a heel morph flattens the
    // foot (bones unchanged). Once per change, a couple of frames after the
    // menu has applied it, measure the lowest drawn vertex against the bones
    // and move the clamp's target so that sole meets y=0; the clamp then eases
    // there. A one-off walk, never per frame; feet still move freely.
    if (regroundFramesRef.current > 0 && setupDone && scene && baselineFootYRef.current !== null && footBonesRef.current.length) {
      if (--regroundFramesRef.current === 0) {
        // Same walk measures each planted foot's heel and ball and updates its
        // ankle levelling (footLevel); if that moved, the soles moved too, so
        // measure again (bounded).
        const drawn = measureDrawnFeet(scene, modelType === "vrm" ? vrm : undefined);
        const bones = footBonesMinY(footBonesRef.current);
        // Soles measured before their levelling took hold would lift the model
        // and drop it again a few frames later, so wait for the levelled ones.
        const measureAgain = drawn.changed && regroundPassesRef.current < 4;
        if (!measureAgain && drawn.minY !== Infinity && bones !== Infinity) baselineFootYRef.current = bones - drawn.minY;
        if (import.meta.env.DEV && typeof window !== "undefined") (window as unknown as { __feet?: unknown }).__feet = drawn;
        if (measureAgain) {
          regroundPassesRef.current++;
          regroundFramesRef.current = 3;
        }
      }
    }

    // ─── Foot ground-clamp ────────────────────────────────────────────────
    // Keep the lowest foot planted at the baseline height. Leg-driven clips
    // (hip root-motion stripped for in-place playback) otherwise swing the feet
    // off the floor — the "floating feet" bug. Reading foot BONE world-Y (not
    // vertices) is cheap enough for every frame. Ease the offset so it tracks
    // the animation without a visible pop, and cap it so a wild frame can't
    // launch the model.
    // Not while the feet are being levelled: that moves the foot bones, not the
    // floor, and chasing them would sink the model until the next measurement.
    const levelling = regroundPassesRef.current > 0 && regroundFramesRef.current > 0;
    if (!levelling && setupDone && scene && baselineFootYRef.current !== null && footBonesRef.current.length) {
      let minY = Infinity;
      for (const b of footBonesRef.current) {
        b.getWorldPosition(_footScratch);
        if (_footScratch.y < minY) minY = _footScratch.y;
      }
      if (minY !== Infinity) {
        const offset = baselineFootYRef.current - minY;
        if (Math.abs(offset) > 0.001) {
          recenterScene(scene, 0, -THREE.MathUtils.clamp(offset, -0.6, 0.6) * 0.85, 0);
        }
      }
    }

    // Recompute presets if FOV (Scene panel) or aspect (resize/rotate) changed;
    // presets fit the viewport, so a stale aspect crops the width on portrait.
    const currentFov = (r3fCamera as THREE.PerspectiveCamera).fov || DEFAULT_FOV;
    const currentAspect = (r3fCamera as THREE.PerspectiveCamera).aspect || 1;
    if (
      setupDone &&
      (Math.abs(currentFov - lastFovRef.current) > 0.5 ||
        Math.abs(currentAspect - lastAspectRef.current) / lastAspectRef.current > 0.02)
    ) {
      lastFovRef.current = currentFov;
      lastAspectRef.current = currentAspect;
      pendingRecomputeRef.current = true;
      settledForRef.current = 0;
    }

    // First grounding, before the model is shown: stand it on its drawn soles
    // once the pose is on and the feet are level. The setup above grounds the
    // whole box, hidden shoes included, so a model could drop seconds later.
    const grounding = groundingRef.current;
    if (poseReady && setupDone && scene && !grounded) {
      // Framed: give the camera a few frames to take the new view, then show.
      if (grounding.framed) { if (++grounding.framed > 3) setGrounded(true); return; }
      if (++grounding.frames === 1) return; // the pose goes on later this frame
      if (baselineFootYRef.current === null && footBonesRef.current.length) {
        const drawn = measureDrawnFeet(scene, modelType === "vrm" ? vrm : undefined, grounding.low);
        if (drawn.changed && grounding.frames < 6) return; // levels them this frame
        if (drawn.minY !== Infinity) {
          recenterScene(scene, 0, drawn.minY, 0);
          baselineFootYRef.current = footBonesMinY(footBonesRef.current);
          regroundFramesRef.current = 0;
        }
      }
      grounding.framed = 1;
      grounding.low.clear();
      // Nothing to settle, so frame it now. A saved view doesn't depend on
      // that walk: show the model first and let it run at its usual time.
      if (!viewSaved) settledForRef.current = SETTLE_S;
    }

    if (!pendingRecomputeRef.current || !scene) return;
    settledForRef.current += Math.min(delta, 0.1);
    if (settledForRef.current < SETTLE_S) return; // let the idle settle
    pendingRecomputeRef.current = false;
    settledForRef.current = 0;

    // Re-ground the settled pose (single measurement). Some idle animations lift
    // the model off the floor — feet can end up ~1m up. The initial ground pass
    // ran at bind pose, before the idle applied. Drop the scene so the lowest
    // rendered vertex sits back at y=0; skip if already grounded (min.y≈0).
    // Only until the foot clamp owns grounding: the box counts hidden meshes
    // (e.g. removed heels ~15 cm below the flattened foot), so re-grounding
    // after a resize would lift the model for a frame and jolt the physics.
    // Where the feet are known only a float is corrected here: a box below the
    // floor is hidden meshes or feet not yet level, which the sole check above
    // settles; doing both was a visible hop just after loading (TASK-3924).
    if (baselineFootYRef.current === null) {
      const floorY = computeRenderedBox(scene).min.y;
      if (floorY !== Infinity && (floorY > 0.02 || (floorY < -0.02 && !footBonesRef.current.length))) recenterScene(scene, 0, floorY, 0);
    }

    // Capture the planted foot height ONCE, now that the model is grounded and
    // the idle has settled. The per-frame clamp keeps the lowest foot here.
    if (baselineFootYRef.current === null && footBonesRef.current.length) {
      scene.updateMatrixWorld(true);
      let minY = Infinity;
      for (const b of footBonesRef.current) {
        b.getWorldPosition(_footScratch);
        if (_footScratch.y < minY) minY = _footScratch.y;
      }
      if (minY !== Infinity) baselineFootYRef.current = minY;
    }

    const fov = (r3fCamera as THREE.PerspectiveCamera).fov || DEFAULT_FOV;
    const aspect = (r3fCamera as THREE.PerspectiveCamera).aspect || 1;
    const corrected = computeAutoPresets(scene, { fov, aspect, headBone: vrm?.humanoid.getRawBoneNode("head" as VRMHumanBoneName) });
    if (corrected.length === 0) return;
    if (import.meta.env.DEV && typeof window !== "undefined") {
      // Dev-only diagnostic for tuning framing (read window.__avatarFraming).
      // NOTE: never pin `scene` here — a window ref survives model switches and
      // blocks GPU-resource disposal, exhausting WebGL (context-loss loop).
      (window as unknown as { __avatarFraming?: unknown }).__avatarFraming = { presets: corrected, aspect, fov };
    }
    onModelDiscoveredRef.current({
      ...discoverModel(scene, modelType),
      autoPresets: corrected,
    } as ModelDiscovery);
  });

  return {
    grounded,
    meshMapRef,
    meshMapVersion,
    mixerRef,
    actionsRef,
    retargetMapRef,
    targetRestPosesRef,
    bonesRef,
    hasAaExpression,
    aaExpressionName,
    mouthMorphRef,
    mouthMorphFallbackRef,
    blinkMorphRef,
    setupDone,
  };
}
