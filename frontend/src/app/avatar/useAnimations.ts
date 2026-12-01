import { useEffect, useEffectEvent, useRef } from "react";
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { VRM } from "@pixiv/three-vrm";
import type { ModelType, AnimationClipConfig } from "./types";
import { retargetAnimationClip, retargetMixamoClipForVRM, extractRestPoses } from "./retarget";

interface UseAnimationsArgs {
  animationClips?: AnimationClipConfig[];
  modelType: ModelType;
  vrm?: VRM;
  mixerRef: React.MutableRefObject<THREE.AnimationMixer | null>;
  actionsRef: React.MutableRefObject<Map<string, THREE.AnimationAction>>;
  retargetMapRef: React.MutableRefObject<Map<string, string>>;
  targetRestPosesRef: React.MutableRefObject<Map<string, THREE.Quaternion>>;
  meshMapVersion: number;
  setupDone: boolean;
  activeClipName?: string | null;
  onClipComplete?: () => void;
}

/** Dep key so clips that arrive after the rig is ready still get loaded. */
export function animationClipsKey(clips?: AnimationClipConfig[]): string {
  return (clips ?? []).map(({ name, path }) => `${name}\u0000${path}`).join("\u0001");
}

export function useAnimations({
  animationClips,
  modelType,
  vrm,
  mixerRef,
  actionsRef,
  retargetMapRef,
  targetRestPosesRef,
  meshMapVersion,
  setupDone,
  activeClipName,
  onClipComplete,
}: UseAnimationsArgs) {
  const activeClipNameRef = useRef<string | null>(null);
  const pendingClipRef = useRef<string | null>(null);
  const onClipCompleteRef = useRef(onClipComplete);
  useEffect(() => { onClipCompleteRef.current = onClipComplete; }, [onClipComplete]);

  // ─── Load external FBX animation clips ────────────────────────────────────
  // useEffectEvent captures the latest animationClips / vrm / mixerRef refs
  // without forcing them into the effect's dep array. The effect only re-runs
  // when the model rig is ready (setupDone / meshMapVersion / modelType) or
  // the clip list changes (clips are fetched in parallel with the model).
  const loadAnimationClips = useEffectEvent(() => {
    const ready = modelType === "vrm" ? setupDone : meshMapVersion > 0;
    if (!animationClips?.length || !ready) return undefined;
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

          let retargeted: THREE.AnimationClip;
          if (modelType === "vrm" && vrm) {
            // VRM uses its own retargeting
            retargeted = retargetMixamoClipForVRM(clip, vrm, animFbx);
          } else {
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
            retargeted = clip;
          }

          const action = mixerRef.current.clipAction(retargeted);
          actionsRef.current.set(name, action);

          // VRM: Auto-play the first clip as default idle
          if (modelType === "vrm" && name === animationClips[0]?.name && !activeClipNameRef.current && !pendingClipRef.current) {
            action.reset().fadeIn(0.5).play();
            activeClipNameRef.current = name;
          }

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
  }, [meshMapVersion, setupDone, modelType, clipsKey]);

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
    } else if (modelType === "vrm") {
      // VRM: No clip selected — crossfade to default idle instead of rest pose
      const idleName = animationClips?.[0]?.name;
      const idleAction = idleName ? actionsRef.current.get(idleName) : null;
      if (idleAction && prevAction && prevAction !== idleAction) {
        // Same ordering rule as above: start + reset idle FIRST, crossfade LAST,
        // or reset()'s stopFading() cancels the fade and flashes the T-pose.
        idleAction.setLoop(THREE.LoopRepeat, Infinity);
        idleAction.reset().play();
        prevAction.crossFadeTo(idleAction, 0.3, true);
        activeClipNameRef.current = idleName!;
      } else if (prevAction) {
        prevAction.fadeOut(0.3);
      }
      pendingClipRef.current = null;
      return; // Don't set activeClipNameRef to null — idle is still playing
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
  }, [activeClipName, meshMapVersion, setupDone, modelType]);

  return { activeClipNameRef };
}
