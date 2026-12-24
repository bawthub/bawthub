import React from "react";
import * as THREE from "three";
import { useLoader, useThree } from "@react-three/fiber";
import { useGarmentDepthBias } from "./garmentDepthBias";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFLoader, type GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM } from "@pixiv/three-vrm";
import { useProfilePhysics } from "./profilePhysics";
import { useMotionRecorder } from "./useMotionRecorder";
import { configureAvatarLoader } from "./loaderSetup";
import { loadForViewer } from "./modelFiles";
import { freeModel } from "./modelMemory";

// ─── GPU resource disposal ──────────────────────────────────────────────────
// A model mounts as a user-owned <primitive> from useLoader; R3F does NOT
// dispose it on unmount, and useLoader caches the parsed object by URL. So a
// Canvas remount (avatar page on→off→on) or a model switch leaves the old
// model's geometries + textures resident on the GPU. That accumulation is what
// crashes low-VRAM mobile GPUs — the "white flash then reload" (renderer
// process killed + Chrome auto-restore). Fix: on unmount, free everything the
// model holds, on the GPU and in the page (TASK-3889), and evict the loader
// cache so the next mount reloads a fresh object instead of an emptied one.

/** How many mounted views draw each model, and the models already emptied. */
const users = new WeakMap<THREE.Object3D, number>();
const freed = new WeakSet<THREE.Object3D>();

function useDisposeOnUnmount(
  object: THREE.Object3D,
  loader: typeof FBXLoader | typeof GLTFLoader,
  modelPath: string,
  parser?: GLTFParser,
): void {
  const [, reload] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    // A view restarting itself can pick up the old view's model from the cache
    // just before that view closes: share it, or load afresh if it is gone.
    if (freed.has(object)) {
      useLoader.clear(loader, modelPath);
      reload();
      return;
    }
    users.set(object, (users.get(object) ?? 0) + 1);
    return () => {
      const left = (users.get(object) ?? 1) - 1;
      users.set(object, left);
      if (left > 0) return;
      // Evict the cached parse so the NEXT mount reloads clean — the object
      // freed here must never be reused (its textures/geometry are gone).
      useLoader.clear(loader, modelPath);
      freed.add(object);
      freeModel(object, parser);
    };
  }, [object, loader, modelPath, parser]);
}
import type {
  ModelDiscovery, MaterialOverrides, AnimationClipConfig,
} from "./types";
import { detectModelType } from "./utils";
import { useModelSetup } from "./useModelSetup";
import { useAnimations } from "./useAnimations";
import { useLipSync } from "./useLipSync";
import { preloadMotion, useCreatureMotion, type CreatureConversation } from "./creature/useCreatureMotion";
import type { ClipRequestSource } from "./creature/CreatureMotion";
import type { PoseDriver } from "./pose/poseDriver";
import { useStyleLayers } from "./useStyleLayers";
import type { StyleSpec } from "./styleLayers";
import { useModelControls } from "./useModelControls";

/** The look builds on the file's state rather than the menu's startup look
 *  (its base is chosen where it loads; see withControlsBase). */
const legacyLookOf = (m: MaterialOverrides) => m.modelControlsBase === "file";
import { useModelParticles, useParticleFrame } from "./particles/useModelParticles";
import { markEmoteHead } from "./emotes/AvatarEmote";
import { menuStyleValues, readControlsSpec, styleControlsDriven, styleInheritedControls, withMeshLinkedValues, type ControlsSpec } from "./modelControls";

/** Menu values with a hidden shoe's toggle off (withMeshLinkedValues), so a
 *  mesh hide of a piece that reshapes the body takes the reshape with it. */
function useMeshLinkedValues(
  parser: { json: unknown } | undefined,
  saved: Record<string, number> | undefined,
  meshVisibility: Record<string, boolean>,
): Record<string, number> | undefined {
  const spec = React.useMemo(() => (parser ? readControlsSpec(parser.json) : null), [parser]);
  return React.useMemo(() => withMeshLinkedValues(spec, saved, meshVisibility), [spec, saved, meshVisibility]);
}

/** Saved Style values with the menu's Style settings where they apply
 *  (explicit menu choices; defaults only where Style saved nothing). */
function useMenuStyleValues(
  controls: ControlsSpec | null,
  style: Record<string, number> | undefined,
  menu: Record<string, number> | undefined,
  fileBase = false,
): Record<string, number> | undefined {
  return React.useMemo(() => menuStyleValues(controls, menu, style, fileBase), [controls, style, menu, fileBase]);
}

/** What untouched menu params show: the scene's state, plus what saved Style
 *  already shows for params that only drive Style. */
function useMenuInherited(
  controls: ControlsSpec | null,
  styleSpec: StyleSpec | null,
  observed: Record<string, number>,
  style: Record<string, number> | undefined,
  menu: Record<string, number> | undefined,
  fileBase = false,
): Record<string, number> {
  return React.useMemo(() => {
    const parents: Record<string, string> = {};
    for (const c of styleSpec?.controls ?? []) if (c.parent) parents[c.id] = c.parent;
    const fromStyle = styleInheritedControls(controls, menu, style, parents, fileBase);
    // Style-only params can't be seen in the scene graph: effective Style wins.
    return Object.keys(fromStyle).length ? { ...observed, ...fromStyle } : observed;
  }, [controls, styleSpec, observed, style, menu, fileBase]);
}

const NONE: Record<string, number> = {};

/** Report discovery with the model's declared style controls attached. */
function useDiscoveryWithStyle(
  onModelDiscovered: (info: ModelDiscovery) => void,
  spec: StyleSpec | null,
  scene: THREE.Object3D,
  controls: ControlsSpec | null = null,
  inherited: Record<string, number> = NONE,
): (info: ModelDiscovery) => void {
  const last = React.useRef<{ scene: THREE.Object3D; info: ModelDiscovery } | null>(null);
  const cb = React.useRef(onModelDiscovered);
  React.useEffect(() => { cb.current = onModelDiscovered; }, [onModelDiscovered]);
  const report = React.useCallback(
    (info: ModelDiscovery) => {
      last.current = { scene, info };
      // Dedicated Style targets must not also be editable as manual morphs.
      const paired = new Set(spec?.controls.flatMap(({ morphPair }) => morphPair ? [morphPair.narrow, morphPair.wide] : []));
      cb.current({
        ...info,
        ...(paired.size ? { morphTargets: info.morphTargets.filter((m) => !paired.has(m.name)) } : {}),
        // Style controls an imported menu row drives are that row's, not the Style list's.
        ...(spec ? { styleControls: spec.controls.filter((c) => !styleControlsDriven(controls).has(c.id)) } : {}),
        ...(spec?.groups ? { materialGroups: spec.groups } : {}),
        ...(controls ? { modelControls: controls, modelControlsInherited: inherited } : {}),
      });
    },
    [spec, scene, controls, inherited],
  );
  // Setup reports discovery once; re-report only when the controls change
  // after that for the same model (e.g. a failed layer install withdraws them).
  React.useEffect(() => {
    if (last.current && last.current.scene === scene) report(last.current.info);
  }, [report, scene]);
  return report;
}

/** Forget a failed load so Retry fetches the file again (TASK-3094). */
export function clearAvatarModelCache(modelPath: string): void {
  useLoader.clear(GLTFLoader, modelPath);
  useLoader.clear(FBXLoader, modelPath);
}

export interface AvatarModelProps {
  modelPath: string;
  isSpeaking: boolean;
  audioAmplitudeRef: React.RefObject<number>;
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  meshVisibility: Record<string, boolean>;
  morphOverrides: Record<string, number>;
  materialOverrides: MaterialOverrides;
  onModelDiscovered: (info: ModelDiscovery) => void;
  animationClips?: AnimationClipConfig[];
  activeClipName?: string | null;
  /** Who asked for activeClipName: the reply classifier (a signal) or a person (plays). */
  activeClipSource?: ClipRequestSource;
  onClipComplete?: () => void;
  armSpaceOffset?: number;
  boneMappingOverride?: Map<string, string> | null;
  morphTargetOverride?: { mouthOpen?: string; blink?: string } | null;
  /** Conversation state for models with their own motion file (TASK-3153). */
  conversation?: CreatureConversation;
  /** Hand-made poses and saved pose animations (TASK-3511), VRM only. */
  poseDriver?: PoseDriver;
  /** The starting view is a saved angle, so showing the model needn't wait for framing. */
  viewSaved?: boolean;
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
  modelPath, isSpeaking, audioAmplitudeRef, analyserRef,
  meshVisibility, morphOverrides, materialOverrides, onModelDiscovered,
  animationClips, activeClipName, onClipComplete, armSpaceOffset = 0,
  boneMappingOverride, morphTargetOverride,
}: AvatarModelProps) {
  const fbx = useLoader(FBXLoader, modelPath, (loader) => loadForViewer(loader, clearAvatarModelCache));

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
    audioAmplitudeRef,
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

/** Keep a freshly loaded scene hidden until its saved look is applied.
 *  Setup bumps `meshMapVersion` once per scene; effects declared before this
 *  hook (visibility, morphs, materials, controls) have run by the time this
 *  one sees the bump, so the first drawn frame is the saved appearance rather
 *  than the whole wardrobe. */
function useShowWhenApplied(scene: THREE.Object3D, meshMapVersion: number, partsReady: boolean): React.RefObject<THREE.Group | null> {
  const group = React.useRef<THREE.Group>(null);
  // The setup version this scene arrived with; a later bump means its setup ran.
  const [start, setStart] = React.useState({ scene, version: meshMapVersion });
  if (start.scene !== scene) setStart({ scene, version: meshMapVersion });
  const ready = partsReady && start.scene === scene && meshMapVersion !== start.version;
  // The group mounts hidden (visible={false} never changes, so R3F never
  // re-applies it); this effect alone flips it.
  // Once shown it stays shown: motion that arrives late must not blink it.
  const shown = React.useRef<THREE.Object3D | null>(null);
  React.useEffect(() => {
    if (ready) shown.current = scene;
    if (group.current) group.current.visible = shown.current === scene;
  }, [ready, scene]);
  return group;
}

// ─── GLB/GLTF Loader Shell ─────────────────────────────────────────────────

function GlbModel({
  modelPath, isSpeaking, audioAmplitudeRef, analyserRef,
  meshVisibility, morphOverrides, materialOverrides, onModelDiscovered,
  animationClips, activeClipName, onClipComplete, armSpaceOffset = 0,
  boneMappingOverride, morphTargetOverride,
}: AvatarModelProps) {
  const gl = useThree((s) => s.gl);
  const gltf = useLoader(GLTFLoader, modelPath, (loader) =>
    configureAvatarLoader(loader, gl, { forget: clearAvatarModelCache }),
  );
  // Before useModelControls: it hides the emitters' inactive gates first.
  const legacyLook = legacyLookOf(materialOverrides);
  const menuValues = useMeshLinkedValues(gltf.parser, materialOverrides.modelControls, meshVisibility);
  const particles = useModelParticles(gltf.parser, gltf.scene, menuValues);
  const { spec: controlsSpec, reapply: reapplyControls, inherited: controlsInherited } = useModelControls(gltf.parser, gltf.scene, menuValues, legacyLook);
  // TASK-3641: skin a hair beyond worn clothes stays hidden behind them.
  useGarmentDepthBias(gltf.scene, gltf.parser, controlsSpec);
  const styleValues = useMenuStyleValues(controlsSpec, materialOverrides.styleControls, menuValues, legacyLook);
  const { spec: styleSpec, ready: styleReady } = useStyleLayers(gltf.parser, gltf.scene, styleValues);
  const menuInherited = useMenuInherited(controlsSpec, styleSpec, controlsInherited, materialOverrides.styleControls, menuValues, legacyLook);
  const reportDiscovery = useDiscoveryWithStyle(onModelDiscovered, styleSpec, gltf.scene, controlsSpec, menuInherited);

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
    onModelDiscovered: reportDiscovery,
  });
  // After useModelSetup's visibility/morph effects, so menu-claimed targets keep the menu's state.
  React.useEffect(() => { reapplyControls(); }, [reapplyControls, meshVisibility, morphOverrides, materialOverrides.materialVisibility, setup.meshMapVersion]);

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
    audioAmplitudeRef,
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
  useParticleFrame(particles); // after the mixer poses the hands

  useDisposeOnUnmount(gltf.scene, GLTFLoader, modelPath, gltf.parser);
  // Declared last so it runs after every effect above has applied the look.
  const shownRef = useShowWhenApplied(gltf.scene, setup.meshMapVersion, styleReady);

  return <group ref={shownRef} visible={false}><primitive object={gltf.scene} /></group>;
}

/** Starts compiling the drawn parts' shaders while the model is still hidden.
 *  The browser does that off the page's thread, so it overlaps the wait for the
 *  motion and the floor instead of following it. */
function useWarmShaders(model: THREE.Object3D, looksReady: boolean): void {
  const { gl, camera, scene } = useThree();
  React.useEffect(() => {
    if (!looksReady) return;
    const drawn: THREE.Object3D[] = [];
    model.traverseVisible((o) => { if ((o as THREE.Mesh).isMesh) drawn.push(o); });
    // compile() walks everything it is given, hidden wardrobe included, so hand
    // it a stand-in that lists only what will be drawn.
    const parts = new THREE.Object3D();
    parts.traverse = (visit) => drawn.forEach(visit);
    parts.traverseVisible = () => {};
    gl.compile(parts, camera, scene);
  }, [gl, camera, scene, model, looksReady]);
}

// ─── VRM Loader Shell ───────────────────────────────────────────────────────

function VrmModel({
  modelPath, isSpeaking, audioAmplitudeRef, analyserRef,
  meshVisibility, morphOverrides, materialOverrides, onModelDiscovered,
  animationClips, activeClipName, activeClipSource = "user", onClipComplete, armSpaceOffset = 0,
  morphTargetOverride, conversation, poseDriver, viewSaved,
}: AvatarModelProps) {
  const gl = useThree((s) => s.gl);
  preloadMotion(modelPath); // before the loader suspends; shared, so re-renders cost nothing
  const gltf = useLoader(GLTFLoader, modelPath, (loader) =>
    configureAvatarLoader(loader, gl, { vrm: true, forget: clearAvatarModelCache }),
  );
  const vrm = gltf.userData.vrm as VRM;
  // Before useModelControls: it hides the emitters' inactive gates first.
  const legacyLook = legacyLookOf(materialOverrides);
  const menuValues = useMeshLinkedValues(gltf.parser, materialOverrides.modelControls, meshVisibility);
  const particles = useModelParticles(gltf.parser, vrm.scene, menuValues);
  const { spec: controlsSpec, reapply: reapplyControls, inherited: controlsInherited } = useModelControls(gltf.parser, vrm.scene, menuValues, legacyLook);
  // TASK-3641: skin a hair beyond worn clothes stays hidden behind them.
  useGarmentDepthBias(vrm.scene, gltf.parser, controlsSpec, vrm);
  const styleValues = useMenuStyleValues(controlsSpec, materialOverrides.styleControls, menuValues, legacyLook);
  const { spec: styleSpec, ready: styleReady } = useStyleLayers(gltf.parser, vrm.scene, styleValues);
  const menuInherited = useMenuInherited(controlsSpec, styleSpec, controlsInherited, materialOverrides.styleControls, menuValues, legacyLook);
  const reportDiscovery = useDiscoveryWithStyle(onModelDiscovered, styleSpec, vrm.scene, controlsSpec, menuInherited);

  // A model's own motion file, or the shared humanoid one retargeted onto it;
  // when one loads it owns the body and the old clip catalog steps aside.
  const { motionRef: creatureRef, ready: creatureReady, settled: motionSettled } = useCreatureMotion(vrm, modelPath);

  const setup = useModelSetup({
    scene: vrm.scene,
    modelType: "vrm",
    modelPath,
    vrm,
    meshVisibility,
    morphOverrides,
    materialOverrides,
    morphTargetOverride,
    onModelDiscovered: reportDiscovery,
    poseReady: styleReady && creatureReady,
    viewSaved,
  });
  // After useModelSetup's visibility/morph effects, so menu-claimed targets keep the menu's state.
  React.useEffect(() => { reapplyControls(); }, [reapplyControls, meshVisibility, morphOverrides, materialOverrides.materialVisibility, setup.meshMapVersion]);

  const conversationRef = React.useRef(conversation);
  React.useEffect(() => { conversationRef.current = conversation; });
  // TASK-3574: the emote mark rides beside this bone.
  React.useEffect(() => markEmoteHead(vrm.scene, vrm.humanoid?.getRawBoneNode("head")), [vrm]);
  const { mixerRef: legacyMixerRef } = setup;
  React.useEffect(() => {
    if (creatureReady) legacyMixerRef.current?.stopAllAction();
  }, [creatureReady, legacyMixerRef]);
  // A clip asked for by name (the LLM, or the Animations list) plays as the
  // nearest gesture; unknown names finish at once so the caller isn't stuck.
  const activeClipSourceRef = React.useRef(activeClipSource);
  React.useEffect(() => { activeClipSourceRef.current = activeClipSource; });
  const onClipCompleteRef = React.useRef(onClipComplete);
  React.useEffect(() => { onClipCompleteRef.current = onClipComplete; });
  // TASK-3511: pose mode and saved pose animations drive this model's bones.
  React.useEffect(() => {
    poseDriver?.bind(vrm);
    return () => poseDriver?.bind(null);
  }, [poseDriver, vrm]);
  // A saved pose animation picked by name plays over her motion instead.
  const poseClip = poseDriver?.has(activeClipName) ? activeClipName : null;
  React.useEffect(() => {
    if (!poseDriver || !poseClip) return;
    poseDriver.play(poseClip, () => onClipCompleteRef.current?.());
    return () => poseDriver.stop();
  }, [poseDriver, poseClip]);
  const motionClipName = poseClip ? null : activeClipName;
  React.useEffect(() => {
    const motion = creatureRef.current;
    if (!creatureReady || !motion || !motionClipName) return;
    const done = () => onClipCompleteRef.current?.();
    if (!motion.request(motionClipName, activeClipSourceRef.current, done)) queueMicrotask(done);
  }, [creatureReady, creatureRef, motionClipName]);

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
    activeClipName: creatureReady ? null : motionClipName,
    onClipComplete,
  });

  useLipSync({
    modelType: "vrm",
    vrm,
    isSpeaking,
    audioAmplitudeRef,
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
    pose: poseDriver,
  });
  useProfilePhysics(vrm, gltf.parser.json, meshVisibility);
  useParticleFrame(particles); // after vrm.update and physics pose the hands
  useMotionRecorder(vrm, modelPath); // last: records the pose as drawn (TASK-3657)

  useDisposeOnUnmount(vrm.scene, GLTFLoader, modelPath, gltf.parser);
  useWarmShaders(vrm.scene, styleReady && setup.meshMapVersion > 0);
  // Declared last so it runs after every effect above has applied the look.
  // Waits for the motion and the floor too, so it is first drawn in its pose
  // and place, not arms out or sinking to the ground.
  const shownRef = useShowWhenApplied(vrm.scene, setup.meshMapVersion, styleReady && motionSettled && (setup.grounded || !creatureReady));

  return <group ref={shownRef} visible={false}><primitive object={vrm.scene} /></group>;
}
