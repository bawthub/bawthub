import { useEffect, useEffectEvent, useRef } from "react";
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import type { ModelType, AnimationClipConfig } from "./types";
import { retargetAnimationClip, extractRestPoses } from "./retarget";

interface UseAnimationsArgs {
  animationClips?: AnimationClipConfig[];
  modelType: Exclude<ModelType, "vrm">;
  mixerRef: React.MutableRefObject<THREE.AnimationMixer | null>;
  actionsRef: React.MutableRefObject<Map<string, THREE.AnimationAction>>;
  retargetMapRef: React.MutableRefObject<Map<string, string>>;
  targetRestPosesRef: React.MutableRefObject<Map<string, THREE.Quaternion>>;
  meshMapVersion: number;
  activeClipName?: string | null;
  onClipComplete?: () => void;
  onClipStarted?: (name: string, started: boolean) => void;
}

/** Dep key so clips that arrive after the rig is ready still get loaded. */
export function animationClipsKey(clips?: AnimationClipConfig[]): string {
  return (clips ?? []).map(({ name, path }) => `${name}\u0000${path}`).join("\u0001");
}

export function useAnimations({
  animationClips,
  modelType,
  mixerRef,
  actionsRef,
  retargetMapRef,
  targetRestPosesRef,
  meshMapVersion,
  activeClipName,
  onClipComplete,
  onClipStarted,
}: UseAnimationsArgs) {
  const activeClipNameRef = useRef<string | null>(null);
  const pendingClipRef = useRef<string | null>(null);
  const onClipCompleteRef = useRef(onClipComplete);
  useEffect(() => { onClipCompleteRef.current = onClipComplete; }, [onClipComplete]);
  const onClipStartedRef = useRef(onClipStarted);
  useEffect(() => { onClipStartedRef.current = onClipStarted; }, [onClipStarted]);

  // ─── Load external FBX animation clips ────────────────────────────────────
  // useEffectEvent captures the latest animationClips / mixerRef refs
  // without forcing them into the effect's dep array. The effect only re-runs
  // when the model rig is ready (meshMapVersion / modelType) or
  // the clip list changes (clips are fetched in parallel with the model).
  const loadAnimationClips = useEffectEvent(() => {
    if (!animationClips?.length || meshMapVersion === 0) return undefined;
    if (!mixerRef.current) return undefined;

    let cancelled = false;
    const loader = new FBXLoader();
    const toLoad = animationClips.filter(({ name }) => !actionsRef.current.has(name));

    (async () => {
      for (const { name, path } of toLoad) {
        if (cancelled || !mixerRef.current) break;
        try {
          const animFbx = await loader.loadAsync(path);
          if (cancelled || !animFbx.animations[0] || !mixerRef.current) continue;
          const clip = animFbx.animations[0];
          clip.name = name;

          // FBX/GLB: filter to rotation tracks, normalize naming, then retarget
          clip.tracks = clip.tracks.filter(track => {
            const targetName = track.name.split(".")[0];
            return targetName.toLowerCase().includes("mixamorig") && !track.name.endsWith(".position");
          });
          for (const track of clip.tracks) {
            track.name = track.name.replace(/^mixamorig([A-Z])/, "mixamorig:$1");
          }
          if (modelType === "glb") {
            // GLB uses rest-pose correction
            const sourceRestPoses = extractRestPoses(animFbx, "mixamorig:?");
            retargetAnimationClip(clip, retargetMapRef.current, sourceRestPoses, targetRestPosesRef.current);
          } else {
            retargetAnimationClip(clip, retargetMapRef.current);
          }

          const action = mixerRef.current.clipAction(clip);
          actionsRef.current.set(name, action);

          // Play pending clip if this was the one being waited for (i.e. it was
          // clicked before its FBX finished loading). Mirror switchActiveClip
          // exactly: one-shot loop + clamp, reset().play() BEFORE the crossfade
          // (reset() wipes fading), and a real 0.3s fade — never fadeIn(0), which
          // snaps the gesture's first frame in for a single un-blended frame
          // (the intermittent "arm pop" flash on first play of a clip). Also wire
          // the finished→idle handoff, which this path was missing entirely.
          if (pendingClipRef.current === name) {
            const prev = activeClipNameRef.current
              ? actionsRef.current.get(activeClipNameRef.current)
              : null;
            action.setLoop(THREE.LoopOnce, 1);
            action.clampWhenFinished = true;
            action.reset().play();
            if (prev && prev !== action) {
              prev.crossFadeTo(action, 0.3, true);
            } else {
              action.fadeIn(0.3);
            }
            activeClipNameRef.current = name;
            pendingClipRef.current = null;
            onClipStartedRef.current?.(name, true);

            const mixer = mixerRef.current;
            if (mixer) {
              const onFinished = (e: THREE.Event) => {
                if ((e as THREE.Event & { action: THREE.AnimationAction }).action === action) {
                  mixer.removeEventListener("finished", onFinished);
                  onClipCompleteRef.current?.();
                }
              };
              mixer.addEventListener("finished", onFinished);
            }
          }
        } catch (err) {
          console.warn(`[${modelType.toUpperCase()}Model] Failed to load animation:`, name, err);
        }
      }
    })();

    return () => { cancelled = true; };
  });
  const clipsKey = animationClipsKey(animationClips);
  useEffect(() => {
    const cleanup = loadAnimationClips();
    return cleanup;
  }, [meshMapVersion, modelType, clipsKey]);

  // ─── Switch active animation clip with crossfade ──────────────────────────
  const switchActiveClip = useEffectEvent(() => {
    if (!mixerRef.current) return undefined;
    const prevName = activeClipNameRef.current;
    if (prevName === (activeClipName ?? null)) return;

    const prevAction = prevName ? actionsRef.current.get(prevName) : null;
    const nextAction = activeClipName ? actionsRef.current.get(activeClipName) : null;

    if (nextAction) {
      // Order matters: configure + reset().play() the incoming action BEFORE the
      // crossfade. THREE's reset() calls stopFading() internally, so resetting
      // AFTER crossFadeTo/fadeIn wipes the fade that was just set up — the
      // outgoing clip drops to zero weight with nothing at full weight to replace
      // it, flashing the bind (T-)pose for a frame or two.
      nextAction.setLoop(THREE.LoopOnce, 1);
      nextAction.clampWhenFinished = true;
      nextAction.reset().play();
      if (prevAction && prevAction !== nextAction) {
        prevAction.crossFadeTo(nextAction, 0.3, true);
      } else {
        nextAction.fadeIn(0.3);
      }
      pendingClipRef.current = null;
      activeClipNameRef.current = activeClipName ?? null;
      if (activeClipName) onClipStartedRef.current?.(activeClipName, true);

      // Notify caller when this one-shot animation finishes
      const mixer = mixerRef.current;
      const onFinished = (e: THREE.Event) => {
        if ((e as THREE.Event & { action: THREE.AnimationAction }).action === nextAction) {
          mixer.removeEventListener("finished", onFinished);
          onClipCompleteRef.current?.();
        }
      };
      mixer.addEventListener("finished", onFinished);
      return () => {
        mixer.removeEventListener("finished", onFinished);
      };
    } else if (activeClipName) {
      // Clip requested but not loaded yet — queue it
      if (prevAction) prevAction.fadeOut(0.3);
      pendingClipRef.current = activeClipName;
    } else {
      // FBX/GLB: Deactivating — fade out current
      if (prevAction) prevAction.fadeOut(0.3);
      pendingClipRef.current = null;
    }

    activeClipNameRef.current = activeClipName ?? null;
  });
  useEffect(() => {
    const cleanup = switchActiveClip();
    return cleanup;
  }, [activeClipName, meshMapVersion, modelType]);

  return { activeClipNameRef };
}
