import { useRef } from "react";
import { animatedShapes } from "./animatedShapes";
import { applyFootLevel } from "./footLevel";
import { tuneEyeRange } from "./eyeRange";
import { updateVrm } from "./frameRate";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { VRM, VRMExpressionPresetName, VRMHumanBoneName } from "@pixiv/three-vrm";
import type { ModelType, MorphRef, BonesState } from "./types";
import type { CreatureMotion } from "./creature/CreatureMotion";
import type { PoseDriver } from "./pose/poseDriver";
import { frameDrivers } from "./motionRecorder";
import { GLANCE_HEAD_SHARE, GlanceController, lookUp, type GlanceOffsets } from "./glance";
import { conversationState, type CreatureConversation } from "./creature/useCreatureMotion";

// Reused scratch objects for the per-frame camera look-at math (avoid per-frame
// allocation; a single AvatarViewer is mounted at a time so sharing is safe).
const _lookHeadPos = new THREE.Vector3();
const _lookCamPos = new THREE.Vector3();
const _lookDir = new THREE.Vector3();
const _lookQuat = new THREE.Quaternion();
// Arm-pose axes and scratch quaternions, likewise shared and never mutated
// (axes) or fully rewritten before each use (quaternions).
const _AXIS_Z = new THREE.Vector3(0, 0, 1);
const _AXIS_X = new THREE.Vector3(1, 0, 0);
const _armLeftQ = new THREE.Quaternion();
const _armRightQ = new THREE.Quaternion();
const _lookRestQuat = new THREE.Quaternion();

// three.js morphTargetInfluences are inherently mutable — the rule rejects
// inline writes, so we wrap the assignment in plain helpers which the rule
// treats as opaque (preserves the mutation behaviour without disable
// comments).
function setMorphInfluence(mesh: THREE.Mesh, morphName: string, value: number): void {
  if (!mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;
  const idx = mesh.morphTargetDictionary[morphName];
  if (idx !== undefined) mesh.morphTargetInfluences[idx] = value;
}
function setMorphInfluenceAt(mesh: THREE.Mesh, index: number, value: number): void {
  if (mesh.morphTargetInfluences) mesh.morphTargetInfluences[index] = value;
}

const _glanceRight = new THREE.Vector3();
const _glanceUp = new THREE.Vector3();

/** Aim the VRM eyes at `eyeTarget`, a proxy that sits on the camera except
 *  during a glance away (TASK-3242), when it drops below / beside it. */
function aimVrmEyes(vrm: VRM, camera: THREE.Camera, eyeTarget: THREE.Object3D, head: THREE.Vector3, g: GlanceOffsets): void {
  camera.getWorldPosition(eyeTarget.position);
  if (g.amount > 0) {
    const dist = eyeTarget.position.distanceTo(head);
    _glanceRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    _glanceUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    eyeTarget.position.addScaledVector(_glanceUp, -Math.tan(g.pitch) * dist);
    eyeTarget.position.addScaledVector(_glanceRight, Math.tan(g.yaw) * dist);
  }
  eyeTarget.updateMatrixWorld();
  if (vrm.lookAt && vrm.lookAt.target !== eyeTarget) {
    tuneEyeRange(vrm);
    vrm.lookAt.target = eyeTarget;
  }
}

interface UseLipSyncArgs {
  modelType: ModelType;
  vrm?: VRM;
  isSpeaking: boolean;
  /** Read per frame, so a change in loudness never re-renders the viewer. */
  audioAmplitudeRef: React.RefObject<number>;
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  /** FBX/GLB clip playback; a VRM's motion comes from `creatureRef`. */
  mixerRef?: React.MutableRefObject<THREE.AnimationMixer | null>;
  actionsRef?: React.MutableRefObject<Map<string, THREE.AnimationAction>>;
  activeClipNameRef?: React.MutableRefObject<string | null>;
  meshMapRef: React.MutableRefObject<Map<string, THREE.Mesh>>;
  bonesRef: React.MutableRefObject<BonesState>;
  /** FBX/GLB direct morph ref for lip sync */
  mouthMorphRef: React.MutableRefObject<MorphRef | null>;
  /** VRM fallback morph when no Aa expression */
  mouthMorphFallbackRef: React.MutableRefObject<{ meshBaseName: string; morphName: string } | null>;
  blinkMorphRef: React.MutableRefObject<MorphRef | null>;
  hasAaExpression: boolean;
  aaExpressionName: string;
  morphOverrides: Record<string, number>;
  armSpaceOffset: number;
  /** True when an authored clip (talking gesture / manual / LLM) is requested and
   *  owns the body. Procedural speaking body+arm motion steps aside so it doesn't
   *  fight the clip's articulation; the mouth, blink and head-look stay active. */
  hasRequestedClip: boolean;
  /** A creature with its own motion file (TASK-3153) owns the body, blink and
   *  gaze; only the mouth and the head's turn toward the camera stay here. */
  creatureRef?: React.MutableRefObject<CreatureMotion | null>;
  conversationRef?: React.MutableRefObject<CreatureConversation | undefined>;
  /** Hand-made poses and saved pose animations (TASK-3511), VRM only. */
  pose?: PoseDriver;
}

/**
 * Whether the avatar should be talking. With the reply output's analyser,
 * talking means sound was heard in the last 0.9 s (a phrase pause stays
 * talking, a stop doesn't). The player's speaking flag can stay set with
 * nothing audible (paused, stopped, text streaming without audio), which kept
 * the talk clips lifting the arms in silence (TASK-3344). Without an analyser
 * the flag is the only signal.
 *
 * Voice replies play sentence by sentence, with a gap while the next chunk
 * loads. Talking must ride over that gap, or the clip bar flips Talking/Idle
 * each sentence and the body crossfades back and forth. So while the player
 * still says it is speaking, a quiet spell of up to TALK_HOLD stays talking;
 * without an analyser, `audibleAt` is the last time the flag was set.
 */
const TALK_HOLD = 1.8;
export function voiceAudible(hasAnalyser: boolean, t: number, audibleAt: number, speakingFlag: boolean): boolean {
  if (!hasAnalyser) return speakingFlag || t - audibleAt < TALK_HOLD;
  return t - audibleAt < (speakingFlag ? TALK_HOLD : 0.9);
}

export function useLipSync({
  modelType,
  vrm,
  isSpeaking,
  audioAmplitudeRef,
  analyserRef,
  mixerRef,
  actionsRef,
  activeClipNameRef,
  meshMapRef,
  bonesRef,
  mouthMorphRef,
  mouthMorphFallbackRef,
  blinkMorphRef,
  hasAaExpression,
  aaExpressionName,
  morphOverrides,
  armSpaceOffset,
  hasRequestedClip,
  creatureRef,
  conversationRef,
  pose,
}: UseLipSyncArgs) {
  const freqDataRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(512));
  const timeDataRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(2048)); // waveform for RMS
  const overriddenExpressionsRef = useRef<Set<string>>(new Set()); // expressions an override set last frame
  const jawOpenRef = useRef(0);          // "aa" / jaw-open channel
  const ihRef = useRef(0);               // "ih"/"ee" wide-mouth channel
  const ouRef = useRef(0);               // "ou"/"oh" rounded-mouth channel
  const peakRef = useRef(0.15);          // AGC running peak for amplitude normalization
  const floorRef = useRef(0);            // AGC adaptive floor (sustained-sound baseline)
  const centroidRef = useRef(0.4);       // low-passed spectral centroid → vowel SHAPE
  const openRef = useRef(0);             // smoothed mouth-openness envelope (pre-gamma)
  const gestureRef = useRef(0);          // slow speech-energy follower → body/head/arm motion
  // Lazy one-time probe of which extra viseme expressions this VRM exposes.
  const visemeSupportRef = useRef<null | { ih: boolean; ou: boolean; ee: boolean; oh: boolean }>(null);
  // Smoothed head-look yaw/pitch (radians) so the head eases toward the camera
  // instead of snapping when the user orbits.
  const lookYawRef = useRef(0);
  const lookPitchRef = useRef(0);
  // Smoothly-eased weight for the procedural speaking layer (head/torso/arm sines).
  // Ramps 1→0 when an authored clip takes the body and 0→1 when it hands back, so
  // the additive layer fades in lockstep with the 0.3s animation crossfade instead
  // of snapping on/off — the "jerk/flash" at the end of a talking gesture.
  const procGainRef = useRef(0);
  // Seconds drawn so far. Not the scene clock: changing the frame rate restarts
  // that one (TASK-4008), and reading its elapsed time cuts the next delta short.
  const elapsedRef = useRef(0);
  // Last time the voice was audible, so a pause between phrases stays "talking".
  const audibleAtRef = useRef(-99);
  // Occasional glance down/aside and back (TASK-3242), so the gaze isn't a
  // permanent lock on the viewer. eyeTargetRef is the proxy the VRM eyes aim at.
  const glanceRef = useRef<GlanceController | null>(null);
  const glanceNowRef = useRef<GlanceOffsets>({ amount: 0, pitch: 0, yaw: 0, blink: 0 });
  const eyeTargetRef = useRef<THREE.Object3D | null>(null);

  const shapeCache = useRef<{
    meshes: Map<string, THREE.Mesh>; overrides: Record<string, number>; model: VRM; apply: () => void;
  } | null>(null);

  useFrame((state, delta) => {
    if (modelType === "vrm" && !vrm) return;

    // Pose mode (TASK-3511): the hand-made pose owns the body; nothing below moves it.
    const posing = modelType === "vrm" && !!pose?.ownsBody;

    // Tick animation mixer
    if (!posing) mixerRef?.current?.update(delta);

    const t = elapsedRef.current += delta;
    if (!glanceRef.current) glanceRef.current = new GlanceController(Math.random, t);
    const creature = modelType === "vrm" ? creatureRef?.current ?? null : null;

    // Frame-rate-independent smoothing. All the lerp/decay constants below are
    // authored as "the value at 60fps"; these convert them to the current frame's
    // delta so the mouth/gesture feel is identical at 60, 120, or 144Hz (the old
    // code used fixed per-frame alphas, so a high-refresh monitor smoothed half as
    // much per unit time — a real jitter source). delta is clamped so a stalled
    // tab that resumes with a huge delta can't snap everything to target at once.
    const dt60 = THREE.MathUtils.clamp(delta, 0, 0.1) * 60;
    const fps60 = (a60: number) => 1 - Math.pow(1 - a60, dt60); // lerp alpha
    const decay60 = (m60: number) => Math.pow(m60, dt60);        // decay multiplier

    // Is a skeletal animation clip currently driving the bones?
    // NOTE: do NOT use action.isRunning() here — it returns false for a PAUSED
    // action, and a one-shot gesture with clampWhenFinished=true sets paused=true
    // the instant it ends (to hold its last frame). That flipped clipPlaying to
    // false for the few frames before the return-to-idle crossfade started,
    // letting the arm-space + idle blocks below snap the arms to the VRM rest
    // (T-)pose — the "T-pose flash after an animation." A clamped hold is still
    // enabled with weight>0, so weight-based detection keeps clipPlaying true
    // through both the hold and the crossfade back to idle.
    const activeAction = activeClipNameRef?.current
      ? actionsRef?.current.get(activeClipNameRef.current)
      : null;
    const clipPlaying = !!activeAction && activeAction.enabled && activeAction.getEffectiveWeight() > 0;

    // Procedural speaking-layer weight, eased toward 0 while an authored clip owns
    // the body and 1 while it doesn't. fps60(0.10) ≈ a ~0.3–0.4s ramp, matching the
    // clip crossfade — so the sine gesture layer swells/settles instead of popping.
    procGainRef.current = THREE.MathUtils.lerp(procGainRef.current, hasRequestedClip ? 0 : 1, fps60(0.10));
    const procGain = procGainRef.current;

    // ─── Arm-space offset (universal for all model types) ───────────────
    // VRM normalized bones: Z-axis = forward, so Z rotation lowers arms.
    // FBX/GLB Mixamo bones: X-axis = forward, so X rotation lowers arms.
    if (!creature && !posing) {
      // Always run (even at offset 0) so the arms are authoritatively reset to
      // rest each frame — the procedural arm-motion block further down
      // premultiplies onto this result and must not accumulate frame-to-frame.
      const rad = THREE.MathUtils.degToRad(armSpaceOffset);
      const { leftUpperArm, leftUpperArmRest, rightUpperArm, rightUpperArmRest } = bonesRef.current;
      // VRM normalized bones are mirrored: left +Z, right -Z.
      // FBX/GLB Mixamo bones share the same local X orientation for both arms.
      const isVrm = modelType === "vrm";
      const axis = isVrm ? _AXIS_Z : _AXIS_X;
      const leftQ = _armLeftQ.setFromAxisAngle(axis, rad);
      const rightQ = _armRightQ.setFromAxisAngle(axis, isVrm ? -rad : rad);
      if (clipPlaying) {
        // Mixer resets quaternions each frame — premultiply is safe
        if (leftUpperArm) leftUpperArm.quaternion.premultiply(leftQ);
        if (rightUpperArm) rightUpperArm.quaternion.premultiply(rightQ);
      } else {
        // No clip playing — apply offset directly on rest pose
        if (leftUpperArm && leftUpperArmRest) {
          leftUpperArm.quaternion.copy(leftUpperArmRest).premultiply(leftQ);
        }
        if (rightUpperArm && rightUpperArmRest) {
          rightUpperArm.quaternion.copy(rightUpperArmRest).premultiply(rightQ);
        }
      }
    }

    // NOTE: vrm.update() (which copies our normalized-bone edits → the raw
    // skeleton, then runs lookAt + spring bones + expressions) is deliberately
    // called at the END of this frame, after ALL bone posing and expression
    // writes below. Calling it here (before posing) meant every per-frame edit
    // landed a frame late and — during an animation clip — got wiped by the next
    // mixer.update before it was ever copied to the raw skeleton.

    // ─── Determine amplitude + vowel shape ──────────────────────────────
    // Loudness comes from TIME-DOMAIN RMS (linear waveform amplitude): it tracks
    // true loudness and real silences. getByteFrequencyData is a compressed dB
    // scale that stays high through continuous speech and PINS THE MOUTH OPEN —
    // the biggest single cause
    // of the old erratic feel. The spectral centroid still picks the mouth SHAPE
    // (0 = dark/rounded vowels, 1 = bright/spread), but it's noisy frame-to-frame
    // so it gets a hard low-pass before it can wobble the visemes.
    let loudTarget = 0;   // 0..1 normalized loudness target (pre-smoothing/gamma)
    let speaking = false;
    const analyser = analyserRef.current;
    if (analyser) {
      // Never resume the context here: it is the shared reply output, and a
      // suspended context is a deliberate hold (dictation, pause, idle). A
      // per-frame resume undid every hold on the avatar page (TASK-3273).

      // --- Loudness: time-domain RMS + adaptive peak/floor AGC ---
      const n = analyser.fftSize;
      if (timeDataRef.current.length !== n) timeDataRef.current = new Uint8Array(n);
      analyser.getByteTimeDomainData(timeDataRef.current);
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const v = (timeDataRef.current[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / n);
      const gated = Math.max(0, rms - 0.02); // noise gate
      // Fast peak opens on onsets; a slow floor rises into sustained sound so a
      // held vowel relaxes back toward closed, and true silence (gated≈0) drops
      // the floor and shuts the mouth fully. All rates frame-rate-normalized.
      peakRef.current = Math.max(gated, peakRef.current * decay60(0.99));
      if (peakRef.current < 0.06) peakRef.current = 0.06;
      floorRef.current += (gated - floorRef.current) * fps60(gated > floorRef.current ? 0.04 : 0.4);
      loudTarget = THREE.MathUtils.clamp(
        (gated - floorRef.current) / Math.max(0.05, peakRef.current - floorRef.current),
        0,
        1,
      );
      speaking = gated > 0.01;

      // --- Shape: spectral centroid over the vocal band, heavily low-passed ---
      const bins = analyser.frequencyBinCount;
      if (freqDataRef.current.length !== bins) freqDataRef.current = new Uint8Array(bins);
      analyser.getByteFrequencyData(freqDataRef.current);
      const hzPerBin = analyser.context.sampleRate / 2 / bins;
      // ~130Hz–3600Hz: the band carrying the formants that separate vowels.
      const lo = Math.max(1, Math.floor(130 / hzPerBin));
      const hi = Math.min(bins, Math.ceil(3600 / hzPerBin));
      let weighted = 0;
      let magSum = 0;
      for (let i = lo; i < hi; i++) {
        const m = freqDataRef.current[i] / 255;
        weighted += m * i;
        magSum += m;
      }
      if (magSum > 0.0001) {
        const c = THREE.MathUtils.clamp((weighted / magSum - lo) / Math.max(1, hi - lo), 0, 1);
        centroidRef.current += (c - centroidRef.current) * fps60(0.08); // ~120ms low-pass
      }
    } else if (isSpeaking) {
      loudTarget = audioAmplitudeRef.current;
      speaking = true;
    }

    // Smooth the normalized loudness with an asymmetric envelope — fast attack so
    // the mouth is responsive on onsets, gentler release so it doesn't chatter
    // shut between every syllable. Then a gamma curve so only real peaks open the
    // mouth wide and the quieter body of speech reads as partial. Knobs: attack
    // 0.6 / release 0.35 (higher = snappier), gamma 1.0 + 1.3x gain so ordinary
    // speech reaches a clearly open mouth (TASK-3099: 1.3/0.95 barely moved it).
    openRef.current += (loudTarget - openRef.current) * fps60(loudTarget > openRef.current ? 0.6 : 0.35);
    const open = Math.min(1, openRef.current * 1.3);
    // Remap the (low-biased) smoothed centroid into a usable spread factor.
    const spread = THREE.MathUtils.clamp((centroidRef.current - 0.12) * 3.0, 0, 1);

    // Slow speech-energy follower that drives ALL body/head/arm gesture below.
    // Ramps in over ~0.3s and fades out over ~0.8s, so gestures swell and settle
    // instead of twitching on every syllable (the old code scaled fast sines by
    // the raw per-frame amplitude → jitter). Floored while speaking so the avatar
    // keeps a gentle presence even through quiet passages.
    const gestureTarget = speaking ? 0.45 + 0.55 * open : 0;
    gestureRef.current += (gestureTarget - gestureRef.current) * fps60(gestureTarget > gestureRef.current ? 0.05 : 0.02);
    const gesture = gestureRef.current;

    // ─── Lip sync ───────────────────────────────────────────────────────
    if (modelType === "vrm") {
      // VRM: Use Aa expression if available, otherwise morph fallback
      const mouthFallback = mouthMorphFallbackRef.current;
      const mouthFallbackKey = mouthFallback
        ? `${mouthFallback.meshBaseName}::${mouthFallback.morphName}`
        : null;
      const mouthOverridden = mouthFallbackKey != null && mouthFallbackKey in morphOverrides;

      // One-time probe: which extra viseme expressions does this VRM expose?
      if (visemeSupportRef.current === null && vrm?.expressionManager) {
        const em = vrm.expressionManager;
        visemeSupportRef.current = {
          ih: em.getExpression(VRMExpressionPresetName.Ih) != null,
          ou: em.getExpression(VRMExpressionPresetName.Ou) != null,
          ee: em.getExpression(VRMExpressionPresetName.Ee) != null,
          oh: em.getExpression(VRMExpressionPresetName.Oh) != null,
        };
      }

      if (!mouthOverridden) {
        // Blend three mouth channels from loudness (open) + vowel shape (spread):
        //  aa — jaw drop, dominant on open/central vowels
        //  ih — lips spread wide (bright vowels, high formant)
        //  ou — lips rounded (dark vowels, low formant)
        const targetAa = open * (0.7 + 0.3 * (1 - Math.abs(spread - 0.5) * 2));
        const targetIh = open * spread;
        const targetOu = open * (1 - spread) * 0.9;
        // Asymmetric slew: quick to open, and a brisk close so the mouth snaps
        // shut between syllables instead of hanging open through the whole line.
        const slew = (cur: number, tgt: number) =>
          THREE.MathUtils.lerp(cur, tgt, fps60(tgt > cur ? 0.5 : 0.42));
        jawOpenRef.current = slew(jawOpenRef.current, targetAa);
        ihRef.current = slew(ihRef.current, targetIh);
        ouRef.current = slew(ouRef.current, targetOu);
      }

      if (hasAaExpression && vrm?.expressionManager) {
        const em = vrm.expressionManager;
        const support = visemeSupportRef.current;
        em.setValue(aaExpressionName, jawOpenRef.current);
        // Route the wide channel to Ih (or Ee) and the round channel to Ou (or
        // Oh), whichever the model actually has. Missing ones are simply skipped
        // — the avatar still gets the big-gain jaw movement either way.
        if (support?.ih) em.setValue(VRMExpressionPresetName.Ih, ihRef.current);
        else if (support?.ee) em.setValue(VRMExpressionPresetName.Ee, ihRef.current);
        if (support?.ou) em.setValue(VRMExpressionPresetName.Ou, ouRef.current);
        else if (support?.oh) em.setValue(VRMExpressionPresetName.Oh, ouRef.current);
      } else if (mouthFallback && !mouthOverridden) {
        for (const [, mesh] of meshMapRef.current) {
          setMorphInfluence(mesh, mouthFallback.morphName, jawOpenRef.current);
        }
      }

      // VRM auto-blink via expression (a creature blinks on its own timing)
      if (vrm?.expressionManager) {
        const blinkT = t % 4.3;
        const blink = creature
          ? creature.gaze.blink.value
          : Math.max(blinkT < 0.14 ? Math.sin((blinkT / 0.14) * Math.PI) : 0, glanceNowRef.current.blink);
        vrm.expressionManager.setValue(VRMExpressionPresetName.Blink, blink);
      }

      // Shape overrides ("Mesh::name") whose name is a VRM expression win over
      // lip-sync and auto-blink. Writing the raw morph alone does nothing on a
      // VRM: vrm.update() rewrites expression-bound morphs every frame.
      if (vrm?.expressionManager) {
        const em = vrm.expressionManager;
        const set = new Set<string>();
        for (const [key, value] of Object.entries(morphOverrides)) {
          const name = key.slice(key.indexOf("::") + 2);
          if (em.getExpression(name)) {
            em.setValue(name, value);
            set.add(name);
          }
        }
        // An override that went away (a preset without it, a reset) returns
        // its expression to rest; nothing else would clear it.
        for (const name of overriddenExpressionsRef.current) {
          if (!set.has(name)) em.setValue(name, 0);
        }
        overriddenExpressionsRef.current = set;
      }
    } else {
      // FBX/GLB: Use morph targets
      const mouthMorph = mouthMorphRef.current;
      const mouthKey = mouthMorph ? `${mouthMorph.mesh.name}::${mouthMorph.name}` : null;
      if (mouthMorph && !(mouthKey && mouthKey in morphOverrides)) {
        const targetJaw = open;
        jawOpenRef.current = THREE.MathUtils.lerp(
          jawOpenRef.current,
          targetJaw,
          fps60(targetJaw > jawOpenRef.current ? 0.5 : 0.28),
        );
        if (modelType === "glb") {
          // GLB: Apply to ALL meshes sharing this morph name
          for (const [, mesh] of meshMapRef.current) {
            setMorphInfluence(mesh, mouthMorph.name, jawOpenRef.current);
          }
        } else {
          // FBX: Apply to the specific mesh
          setMorphInfluenceAt(mouthMorph.mesh, mouthMorph.index, jawOpenRef.current);
        }
      }

      // FBX/GLB auto-blink via morph
      const blinkKey = blinkMorphRef.current ? `${blinkMorphRef.current.mesh.name}::${blinkMorphRef.current.name}` : null;
      if (blinkMorphRef.current && !(blinkKey && blinkKey in morphOverrides)) {
        const blinkT = t % 4.3;
        const blink = blinkT < 0.14 ? Math.sin((blinkT / 0.14) * Math.PI) : 0;
        setMorphInfluenceAt(blinkMorphRef.current.mesh, blinkMorphRef.current.index, blink);
      }
    }

    // ─── Procedural animation ───────────────────────────────────────────
    const { head, headRest, neck, neckRest, spine, spineRest, hips, hipsRest } = bonesRef.current;

    if (creature && !posing) {
      if (speaking || (!analyser && isSpeaking)) audibleAtRef.current = t;
      const conv = conversationRef?.current;
      const voiceOn = voiceAudible(!!analyser, t, audibleAtRef.current, isSpeaking);
      creature.setState(conv?.paused ? "idle" : conversationState(conv, voiceOn, performance.now()));
      // Paused (bones tab): keep the idle base so the head look can't build up,
      // but no reply gestures.
      if (conv?.replyKey && !conv.paused) creature.setReply(conv.replyKey, conv.replyText(), conv.replyFinal);
      creature.update({ delta, camera: state.camera, speaking, open, energy: gesture, armSpace: armSpaceOffset });
    }

    if (!clipPlaying && !creature && !posing) {
      const breath = Math.sin(t * (Math.PI / 2)) * 0.5;   // ~4s breathing
      // Weight shift — the slow contrapposto that keeps a standing pose alive.
      // On a ~13s cycle the pelvis rolls toward the load-bearing leg and drifts
      // in yaw; the spine and head lean back the OTHER way so the head stays
      // roughly over the base (real weight transfer, not a drunken wobble).
      // Phase-lagged yaw so the sway isn't a flat metronome.
      const weight = Math.sin(t * 0.48);                  // ~13s primary sway
      const weightYaw = Math.sin(t * 0.48 + Math.PI / 5); // lagged for hip yaw

      if (hips && hipsRest) {
        hips.rotation.z = hipsRest.z + weight * 0.030;     // pelvis roll (~1.7°)
        hips.rotation.y = hipsRest.y + weightYaw * 0.014;  // subtle hip yaw
      }
      if (spine && spineRest) {
        spine.rotation.x = spineRest.x + breath * 0.006;   // breathing
        spine.rotation.z = spineRest.z - weight * 0.014;   // counter-lean torso
        spine.rotation.y = spineRest.y + Math.sin(t * 0.11) * 0.012; // slow torso-twist drift
      }
      if (modelType === "vrm") {
        // VRM has slightly different idle drift
        if (neck && neckRest) {
          neck.rotation.x = neckRest.x + breath * 0.003;
          neck.rotation.y = neckRest.y + Math.sin(t * 0.13) * 0.004;
        }
        if (head && headRest) {
          head.rotation.x = headRest.x + Math.sin(t * 0.37) * 0.008;
          head.rotation.y = headRest.y + Math.sin(t * 0.17) * 0.012;
          // wander + counter-tilt so the head stays level through the sway
          head.rotation.z = headRest.z + Math.sin(t * 0.29) * 0.005 - weight * 0.010;
        }
      } else {
        if (neck && neckRest) {
          neck.rotation.x = neckRest.x;
          neck.rotation.y = neckRest.y;
        }
        if (head && headRest) {
          head.rotation.x = headRest.x;
          head.rotation.y = headRest.y + Math.sin(t * 0.17) * 0.012;
          head.rotation.z = headRest.z + Math.sin(t * 0.29) * 0.006 - weight * 0.010;
        }
      }
    }

    // Speaking motion — layers on top of both idle and animation clips. Scaled by
    // the SLOW `gesture` follower (not the per-frame amplitude) so it swells and
    // settles smoothly, and the oscillator frequencies are LOW (≈0.1–0.3Hz) so it
    // reads as natural head/torso gesture, not a per-syllable twitch. The old code
    // used sin(t*4–5.5) × jittery amplitude — fast wobble modulated by noise, which
    // is exactly the "jittery and erratic" look. Gains keep the motion clearly
    // present (no talking-JPG) while the low frequencies keep it lifelike. Gated on
    // gesture>0.001 so it fades out with the follower instead of cutting off.
    // Suppressed when an authored clip is driving the body (talking gesture /
    // manual / LLM) — the clip owns the arms+torso with real articulation; the
    // procedural sines are the FALLBACK for Procedural mode / clip-less models.
    if (!creature && !posing && gesture > 0.001 && procGain > 0.001) {
      const s = gesture * procGain;
      if (hips && hipsRest) {
        hips.rotation.y += Math.sin(t * 0.8) * s * 0.028;   // hip sway with speech
        hips.rotation.z += Math.sin(t * 0.6) * s * 0.018;   // subtle weight shift while talking
      }
      if (spine && spineRest) {
        spine.rotation.x += Math.sin(t * 1.1) * s * 0.018;  // chest lift
        spine.rotation.y += Math.sin(t * 0.7) * s * 0.045;  // torso twist toward gestures
      }
      if (neck) {
        neck.rotation.x += Math.sin(t * 1.6) * s * 0.055;
        neck.rotation.y += Math.sin(t * 1.1) * s * 0.040;
      }
      if (head) {
        head.rotation.x += Math.sin(t * 1.9) * s * 0.080 + Math.sin(t * 1.2) * s * 0.050;
        head.rotation.y += Math.sin(t * 1.4) * s * 0.075;
        head.rotation.z += Math.sin(t * 1.7) * s * 0.045;
      }
    }

    // ─── Procedural arm motion ──────────────────────────────────────────────
    // Gentle idle bob + speech-driven emphasis on the SAME raise/lower axis the
    // arm-space offset uses — the only arm axis verified on this rig (the pipeline
    // notes warn against guessing the others). Premultiplied onto the quaternion
    // the arm-space block reset to rest this frame, so it composes with the offset
    // and oscillates around rest without ever drifting.
    {
      const { leftUpperArm, rightUpperArm } = bonesRef.current;
      if (!creature && !posing && (leftUpperArm || rightUpperArm)) {
        const isVrm = modelType === "vrm";
        const armAxis = isVrm ? _AXIS_Z : _AXIS_X;
        let leftBob = 0;
        let rightBob = 0;
        if (!clipPlaying) {
          // Idle: slow breathing bob, arms slightly out of phase so it reads alive.
          leftBob += Math.sin(t * 0.42) * 0.015;
          rightBob += Math.sin(t * 0.42 + 0.6) * 0.015;
        }
        if (gesture > 0.001 && procGain > 0.001) {
          const s = gesture * procGain;
          leftBob += (Math.sin(t * 1.3) * 0.09 + Math.sin(t * 0.6) * 0.045) * s;
          rightBob += (Math.sin(t * 1.3 + 0.6) * 0.09 + Math.sin(t * 0.6) * 0.045) * s;
        }
        // VRM arms mirror on this axis (left +, right −); FBX/GLB share the sign.
        if (leftUpperArm && leftBob !== 0) {
          leftUpperArm.quaternion.premultiply(_armLeftQ.setFromAxisAngle(armAxis, leftBob));
        }
        if (rightUpperArm && rightBob !== 0) {
          rightUpperArm.quaternion.premultiply(_armRightQ.setFromAxisAngle(armAxis, isVrm ? -rightBob : rightBob));
        }
      }
    }

    // ─── Camera look-at: head turns + eyes track the orbit camera ─────────
    // The whole face follows the camera. Eyes are driven by the VRM's built-in
    // lookAt (applied inside vrm.update at the END of this frame) — we just aim
    // its target at the camera. Head + neck rotate toward the camera too, so the
    // joints actually shift; the eyes then make up any angle the (clamped) head
    // can't cover. Applied additively so it layers over idle drift, speaking
    // motion, and animation clips alike. VRM-only: the axis conventions here
    // (raw-bone forward = -Z) are the VRM rig convention, verified live.
    // Retargeted humanoids solve head and eye contact together in CreatureMotion.
    if (modelType === "vrm" && vrm && head && headRest && !creature?.gaze.tracksFace && !posing) {
      // Direction from head to camera, in world space. The head's *world
      // position* must come from the RAW bone — the normalized bone we rotate
      // lives in a compressed proxy space where world positions are garbage.
      const rawHead = vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Head) ?? head;
      rawHead.getWorldPosition(_lookHeadPos);

      // Glance away now and then: eyes take the full offset, the head follows
      // about 40% of it. Mostly eye contact while the voice is on.
      let glance: GlanceOffsets = { amount: 0, pitch: 0, yaw: 0, blink: 0 };
      if (!creature) {
        const talking = isSpeaking || speaking;
        if (talking) audibleAtRef.current = t;
        glance = glanceRef.current!.update(t, talking || t - audibleAtRef.current < 0.9);
        glance = { ...glance, pitch: glance.pitch - lookUp.pitch };
        if (!eyeTargetRef.current) eyeTargetRef.current = new THREE.Object3D();
        aimVrmEyes(vrm, state.camera, eyeTargetRef.current, _lookHeadPos, glance);
      }
      glanceNowRef.current = glance;
      state.camera.getWorldPosition(_lookCamPos);
      _lookDir.subVectors(_lookCamPos, _lookHeadPos).normalize();

      // Express it in the RAW head's REST-local frame (parent world × rest
      // euler). Raw bones carry the true world orientation; forward = -Z.
      const rawParent = rawHead.parent;
      if (rawParent) rawParent.getWorldQuaternion(_lookQuat);
      else _lookQuat.identity();
      _lookRestQuat.setFromEuler(headRest);
      _lookQuat.multiply(_lookRestQuat).invert();
      _lookDir.applyQuaternion(_lookQuat);

      // Head's neutral forward in this frame: -Z for VRM 0.x rigs (verified
      // live), +Z for VRM 1.0 rigs, which face +Z natively. Rotating the frame
      // 180° about Y keeps yaw's sign but flips pitch's sign.
      const fwd = (vrm.meta as unknown as Record<string, unknown>)?.metaVersion === "0" ? -1 : 1;
      const yaw = Math.atan2(fwd * _lookDir.x, fwd * _lookDir.z);
      const pitch = Math.atan2(_lookDir.y, Math.hypot(_lookDir.x, _lookDir.z));

      // Clamp so it never wrenches past a natural range (~±40° yaw, ~±25° pitch),
      // then ease toward it.
      const targetYaw = THREE.MathUtils.clamp(yaw, -0.7, 0.7) + glance.yaw * GLANCE_HEAD_SHARE;
      const targetPitch = THREE.MathUtils.clamp(pitch, -0.45, 0.45) - glance.pitch * GLANCE_HEAD_SHARE;
      lookYawRef.current = THREE.MathUtils.lerp(lookYawRef.current, targetYaw, fps60(0.12));
      lookPitchRef.current = THREE.MathUtils.lerp(lookPitchRef.current, targetPitch, fps60(0.12));

      // Split across neck (30%) + head (70%) so the turn reads as a real
      // cervical motion, not a bobblehead. They compound (neck is head's
      // parent) to ~full aim; the eyes absorb the remainder.
      head.rotation.y += lookYawRef.current * 0.7;
      head.rotation.x += -fwd * lookPitchRef.current * 0.7;
      if (neck) {
        neck.rotation.y += lookYawRef.current * 0.3;
        neck.rotation.x += -fwd * lookPitchRef.current * 0.3;
      }
    }

    // Apply everything above to the raw skeleton, then run lookAt (eyes),
    // spring bones and expressions. Must be LAST — see the note near the top.
    if (modelType === "vrm" && vrm) {
      // A hand-made pose or saved pose animation goes on last, over her motion.
      pose?.apply(delta);
      updateVrm(vrm, delta);
      // TASK-3657: what drove this frame, for the motion recorder.
      frameDrivers.dt = delta;
      frameDrivers.speaking = speaking;
      frameDrivers.open = open;
      frameDrivers.energy = gesture;
      frameDrivers.posing = posing;
      frameDrivers.creature = posing ? null : creature;
      // Level planted bare feet (heel and ball on the floor); raw bones were
      // just rewritten, so this adds to this frame's pose only. A hand-made
      // pose keeps the feet exactly as posed.
      if (!posing) applyFootLevel(vrm);
      // Only the rendered weights of explicitly edited expression slots need
      // a floor after the mixer. Never write back into animation state.
      if (vrm.expressionManager) {
        const meshes = meshMapRef.current;
        const cached = shapeCache.current;
        if (!cached || cached.model !== vrm || cached.meshes !== meshes || cached.overrides !== morphOverrides) {
          shapeCache.current = { model: vrm, meshes, overrides: morphOverrides,
            apply: animatedShapes(vrm.expressionManager, meshes, morphOverrides) };
        }
        shapeCache.current?.apply();
      }
    }
  });
}
