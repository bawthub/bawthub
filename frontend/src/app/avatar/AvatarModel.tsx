import React from "react";
import * as THREE from "three";
import { useLoader, useThree } from "@react-three/fiber";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM } from "@pixiv/three-vrm";
import { configureAvatarLoader } from "./loaderSetup";

// ─── GPU resource disposal ──────────────────────────────────────────────────
// A model mounts as a user-owned <primitive> from useLoader; R3F does NOT
// dispose it on unmount, and useLoader caches the parsed object by URL. So a
// Canvas remount (avatar page on→off→on) or a model switch leaves the old
// model's geometries + textures resident on the GPU. That accumulation is what
// crashes low-VRAM mobile GPUs — the "white flash then reload" (renderer
// process killed + Chrome auto-restore). Fix: on unmount, walk the scene and
// dispose every geometry/material/texture, then evict the loader cache so the
// next mount reloads a fresh object instead of reusing a disposed one.

function disposeMaterial(material: THREE.Material): void {
  for (const value of Object.values(material)) {
    if (value && (value as THREE.Texture).isTexture) (value as THREE.Texture).dispose();
  }
  material.dispose();
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach(disposeMaterial);
    else if (material) disposeMaterial(material as THREE.Material);
  });
}

function useDisposeOnUnmount(
  object: THREE.Object3D,
  loader: typeof FBXLoader | typeof GLTFLoader,
  modelPath: string,
): void {
  React.useEffect(() => {
    return () => {
      disposeObject3D(object);
      // Evict the cached parse so the NEXT mount reloads clean — the object we
      // just disposed must never be reused (its textures/geometry are gone).
      useLoader.clear(loader, modelPath);
    };
  }, [object, loader, modelPath]);
}
import type {
  ModelDiscovery, MaterialOverrides, AnimationClipConfig,
} from "./types";
import { detectModelType } from "./utils";
import { useModelSetup } from "./useModelSetup";
import { useAnimations } from "./useAnimations";
import { useLipSync } from "./useLipSync";
import { useCreatureMotion, type CreatureConversation } from "./creature/useCreatureMotion";

/** Forget a failed load so Retry fetches the file again (TASK-3094). */
export function clearAvatarModelCache(modelPath: string): void {
  useLoader.clear(GLTFLoader, modelPath);
  useLoader.clear(FBXLoader, modelPath);
}

export interface AvatarModelProps {
  modelPath: string;
  isSpeaking: boolean;
  audioAmplitude: number;
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  meshVisibility: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides: MaterialOverrides;
  onModelDiscovered: (info: ModelDiscovery) => void;
  animationClips?: AnimationClipConfig[];
  activeClipName?: string | null;
  onClipComplete?: () => void;
  armSpaceOffset?: number;
  boneMappingOverride?: Map<string, string> | null;
  morphTargetOverride?: { mouthOpen?: string; blink?: string } | null;
  /** Conversation state for models with their own motion file (TASK-3153). */
  conversation?: CreatureConversation;
}

/** Unified R3F model component — dispatches to FBX/GLB/VRM loader internally */
export default function AvatarModel(props: AvatarModelProps) {
  const modelType = detectModelType(props.modelPath);

  switch (modelType) {
    case "fbx": return <FbxModel {...props} />;
    case "glb": return <GlbModel {...props} />;
    case "vrm": return <VrmModel {...props} />;
  }
}

// ─── FBX Loader Shell ──────────────────────────────────────────────────────

function FbxModel({
  modelPath, isSpeaking, audioAmplitude, analyserRef,
  meshVisibility, morphOverrides, materialOverrides, onModelDiscovered,
  animationClips, activeClipName, onClipComplete, armSpaceOffset = 0,
  boneMappingOverride, morphTargetOverride,
}: AvatarModelProps) {
  const fbx = useLoader(FBXLoader, modelPath);

  const setup = useModelSetup({
    scene: fbx,
    modelType: "fbx",
    modelPath,
    meshVisibility,
    morphOverrides,
    materialOverrides,
    boneMappingOverride,
    morphTargetOverride,
    onModelDiscovered,
  });

  const { activeClipNameRef } = useAnimations({
    animationClips,
    modelType: "fbx",
    mixerRef: setup.mixerRef,
    actionsRef: setup.actionsRef,
    retargetMapRef: setup.retargetMapRef,
    targetRestPosesRef: setup.targetRestPosesRef,
    meshMapVersion: setup.meshMapVersion,
    setupDone: setup.setupDone,
    activeClipName,
    onClipComplete,
  });

  useLipSync({
    modelType: "fbx",
    isSpeaking,
    audioAmplitude,
    analyserRef,
    mixerRef: setup.mixerRef,
    actionsRef: setup.actionsRef,
    activeClipNameRef,
    meshMapRef: setup.meshMapRef,
    bonesRef: setup.bonesRef,
    mouthMorphRef: setup.mouthMorphRef,
    mouthMorphFallbackRef: setup.mouthMorphFallbackRef,
    blinkMorphRef: setup.blinkMorphRef,
    hasAaExpression: setup.hasAaExpression,
    aaExpressionName: setup.aaExpressionName,
    morphOverrides,
    armSpaceOffset,
    hasRequestedClip: activeClipName != null,
  });

  useDisposeOnUnmount(fbx, FBXLoader, modelPath);

  return <primitive object={fbx} />;
}

// ─── GLB/GLTF Loader Shell ─────────────────────────────────────────────────

function GlbModel({
  modelPath, isSpeaking, audioAmplitude, analyserRef,
  meshVisibility, morphOverrides, materialOverrides, onModelDiscovered,
  animationClips, activeClipName, onClipComplete, armSpaceOffset = 0,
  boneMappingOverride, morphTargetOverride,
}: AvatarModelProps) {
  const gl = useThree((s) => s.gl);
  const gltf = useLoader(GLTFLoader, modelPath, (loader) =>
    configureAvatarLoader(loader, gl),
  );

  const setup = useModelSetup({
    scene: gltf.scene,
    modelType: "glb",
    modelPath,
    gltfAnimations: gltf.animations,
    meshVisibility,
    morphOverrides,
    materialOverrides,
    boneMappingOverride,
    morphTargetOverride,
    onModelDiscovered,
  });

  const { activeClipNameRef } = useAnimations({
    animationClips,
    modelType: "glb",
    mixerRef: setup.mixerRef,
    actionsRef: setup.actionsRef,
    retargetMapRef: setup.retargetMapRef,
    targetRestPosesRef: setup.targetRestPosesRef,
    meshMapVersion: setup.meshMapVersion,
    setupDone: setup.setupDone,
    activeClipName,
    onClipComplete,
  });

  useLipSync({
    modelType: "glb",
    isSpeaking,
    audioAmplitude,
    analyserRef,
    mixerRef: setup.mixerRef,
    actionsRef: setup.actionsRef,
    activeClipNameRef,
    meshMapRef: setup.meshMapRef,
    bonesRef: setup.bonesRef,
    mouthMorphRef: setup.mouthMorphRef,
    mouthMorphFallbackRef: setup.mouthMorphFallbackRef,
    blinkMorphRef: setup.blinkMorphRef,
    hasAaExpression: setup.hasAaExpression,
    aaExpressionName: setup.aaExpressionName,
    morphOverrides,
    armSpaceOffset,
    hasRequestedClip: activeClipName != null,
  });

  useDisposeOnUnmount(gltf.scene, GLTFLoader, modelPath);

  return <primitive object={gltf.scene} />;
}

// ─── VRM Loader Shell ───────────────────────────────────────────────────────

function VrmModel({
  modelPath, isSpeaking, audioAmplitude, analyserRef,
  meshVisibility, morphOverrides, materialOverrides, onModelDiscovered,
  animationClips, activeClipName, onClipComplete, armSpaceOffset = 0,
  morphTargetOverride, conversation,
}: AvatarModelProps) {
  const gl = useThree((s) => s.gl);
  const gltf = useLoader(GLTFLoader, modelPath, (loader) =>
    configureAvatarLoader(loader, gl, { vrm: true }),
  );
  const vrm = gltf.userData.vrm as VRM;

  const setup = useModelSetup({
    scene: vrm.scene,
    modelType: "vrm",
    modelPath,
    vrm,
    meshVisibility,
    morphOverrides,
    materialOverrides,
    morphTargetOverride,
    onModelDiscovered,
  });

  // A model's own motion file, or the shared humanoid one retargeted onto it;
  // when one loads it owns the body and the old clip catalog steps aside.
  const { motionRef: creatureRef, ready: creatureReady } = useCreatureMotion(vrm, modelPath);
  const conversationRef = React.useRef(conversation);
  React.useEffect(() => { conversationRef.current = conversation; });
  const { mixerRef: legacyMixerRef } = setup;
  React.useEffect(() => {
    if (creatureReady) legacyMixerRef.current?.stopAllAction();
  }, [creatureReady, legacyMixerRef]);
  // A clip asked for by name (the LLM, or the Animations list) plays as the
  // nearest gesture; unknown names finish at once so the caller isn't stuck.
  const onClipCompleteRef = React.useRef(onClipComplete);
  React.useEffect(() => { onClipCompleteRef.current = onClipComplete; });
  React.useEffect(() => {
    const motion = creatureRef.current;
    if (!creatureReady || !motion || !activeClipName) return;
    const done = () => onClipCompleteRef.current?.();
    if (!motion.playLegacyName(activeClipName, done)) queueMicrotask(done);
  }, [creatureReady, creatureRef, activeClipName]);

  const { activeClipNameRef } = useAnimations({
    animationClips: creatureReady ? undefined : animationClips,
    modelType: "vrm",
    vrm,
    mixerRef: setup.mixerRef,
    actionsRef: setup.actionsRef,
    retargetMapRef: setup.retargetMapRef,
    targetRestPosesRef: setup.targetRestPosesRef,
    meshMapVersion: setup.meshMapVersion,
    setupDone: setup.setupDone,
    activeClipName: creatureReady ? null : activeClipName,
    onClipComplete,
  });

  useLipSync({
    modelType: "vrm",
    vrm,
    isSpeaking,
    audioAmplitude,
    analyserRef,
    mixerRef: setup.mixerRef,
    actionsRef: setup.actionsRef,
    activeClipNameRef,
    meshMapRef: setup.meshMapRef,
    bonesRef: setup.bonesRef,
    mouthMorphRef: setup.mouthMorphRef,
    mouthMorphFallbackRef: setup.mouthMorphFallbackRef,
    blinkMorphRef: setup.blinkMorphRef,
    hasAaExpression: setup.hasAaExpression,
    aaExpressionName: setup.aaExpressionName,
    morphOverrides,
    armSpaceOffset,
    hasRequestedClip: activeClipName != null,
    creatureRef,
    conversationRef,
  });

  useDisposeOnUnmount(vrm.scene, GLTFLoader, modelPath);

  return <primitive object={vrm.scene} />;
}
