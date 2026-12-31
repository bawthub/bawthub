"use client";

import { useThree } from "@react-three/fiber";
import { useEffect } from "react";
import * as THREE from "three";
import SafeEnvironment from "./avatar/SafeEnvironment";

// ─── Types ───────────────────────────────────────────────────────────────────

/** A user-saved camera angle: name + full orbit state (camera pos + look target).
 *  Persisted inside SceneSettings so it rides the existing per-model save path
 *  (no migration). Shares the shape of avatar/types Preset so it slots straight
 *  into the quick-select list alongside the procedural presets. */
export interface CameraPreset {
  id: string;
  name: string;
  pos: [number, number, number];
  tgt: [number, number, number];
}

export interface SceneSettings {
  environmentPreset: string;
  toneMapping: keyof typeof TONE_CURVES;
  fov: number;
  /** User-saved custom camera angles (optional; procedural presets are computed). */
  cameraPresets?: CameraPreset[];
  ambientIntensity: number;
  keyLightIntensity: number;
  keyLightPosition: [number, number, number];
  keyLightColor: string;
  keyLightShadow: boolean;
  keyLightShadowMapSize: number;
  fillLightIntensity: number;
  fillLightPosition: [number, number, number];
  fillLightColor: string;
  /** Frontal "streamer" light aimed at the face — flat, even, shows the face clearly. */
  faceLightIntensity: number;
  faceLightPosition: [number, number, number];
  faceLightColor: string;
  /** Uplight in front, angled up from below the floor. Keep it low: strong, it
   *  erases the shading under the brow, nose and jaw. Directional (MToon barely
   *  responds to point lights); keep Pos Y negative. */
  floorLightIntensity: number;
  floorLightPosition: [number, number, number];
  floorLightColor: string;
  rimLightIntensity: number;
  rimLightPosition: [number, number, number];
  rimLightColor: string;
  rimLightDistance: number;
}

/** The renderer's tone curve for each saved name. "film" bleaches bright skin;
 *  "neutral" keeps colours as the model's textures have them. */
export const TONE_CURVES = {
  neutral: THREE.NeutralToneMapping,
  film: THREE.ACESFilmicToneMapping,
} as const;

/** One warm key from the side, a cooler and weaker fill, a rim from behind.
 *  Changing a value here changes every avatar whose owner never set it. */
const DEFAULT_SCENE_SETTINGS: SceneSettings = {
  environmentPreset: "city",
  toneMapping: "neutral",
  fov: 44,
  ambientIntensity: 0.1,
  keyLightIntensity: 2.3,
  keyLightPosition: [3, 4.5, 5],
  keyLightColor: "#fffaf5",
  keyLightShadow: true,
  keyLightShadowMapSize: 2048,
  fillLightIntensity: 1.6,
  fillLightPosition: [-3, 0.3, 4],
  fillLightColor: "#f4f6ff",
  faceLightIntensity: 0.4,
  faceLightPosition: [0, 2.4, 5],
  faceLightColor: "#ffffff",
  floorLightIntensity: 0.5,
  floorLightPosition: [0, -4, 1.2],
  floorLightColor: "#ffffff",
  rimLightIntensity: 45,
  rimLightPosition: [-1.6, 1.6, -1.8],
  rimLightColor: "#bfe0ff",
  rimLightDistance: 8,
};

/** Loose fur catches the back light as a hard white edge, so it gets a weaker one from further out. */
const FUR_LIGHTS: Partial<SceneSettings> = { rimLightIntensity: 9.7, rimLightPosition: [-3.5, 1.6, -1.8] };

/** Shipped avatars whose own defaults differ (TASK-4979). */
const AVATAR_DEFAULTS: Record<string, Partial<SceneSettings>> = {
  "/models/BawtHubFemale.vrm": FUR_LIGHTS,
  "/models/BawtHubMale.vrm": FUR_LIGHTS,
};

/** What an avatar's settings are until its owner changes them, and what Reset goes back to. */
export function defaultSceneSettings(modelPath: string): SceneSettings {
  return { ...DEFAULT_SCENE_SETTINGS, ...(Object.hasOwn(AVATAR_DEFAULTS, modelPath) && AVATAR_DEFAULTS[modelPath]) };
}

// ─── FOV controller (must be inside Canvas) ──────────────────────────────────

// three.js cameras are inherently mutable — we need to assign camera.fov
// directly to update the projection. The react-hooks/immutability rule
// rejects this when done inline, so we delegate to a plain helper. The rule
// treats external functions as opaque, which keeps it quiet without
// disabling anything.
function applyFov(camera: THREE.PerspectiveCamera, fov: number): void {
  if (camera.fov === fov) return;
  camera.fov = fov;
  camera.updateProjectionMatrix();
}

function FOVController({ fov }: { fov: number }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  useEffect(() => {
    applyFov(camera, fov);
  }, [camera, fov]);
  return null;
}

// ─── Main component ─────────────────────────────────────────────────────────

export default function SceneLighting({ settings }: { settings: SceneSettings }) {
  const s = settings;
  return (
    <>
      <FOVController fov={s.fov} />
      <ambientLight intensity={s.ambientIntensity} />
      <directionalLight
        position={s.keyLightPosition}
        intensity={s.keyLightIntensity}
        color={s.keyLightColor}
        castShadow={s.keyLightShadow}
        shadow-mapSize={[s.keyLightShadowMapSize, s.keyLightShadowMapSize]}
        shadow-bias={-0.0005}
        shadow-normalBias={0.02}
        // A soft edge: a sharp one makes a hand's shadow on the clothes look like a stain.
        shadow-radius={5}
      />
      <directionalLight
        position={s.fillLightPosition}
        intensity={s.fillLightIntensity}
        color={s.fillLightColor}
      />
      {/* Frontal face light — the "streamer softbox": lights the face head-on so
          it reads clearly regardless of the key light's angle. No shadows (fill
          role), so it flattens rather than sculpts. */}
      <directionalLight
        position={s.faceLightPosition}
        intensity={s.faceLightIntensity}
        color={s.faceLightColor}
      />
      {/* Floor uplight — a directionalLight positioned BELOW-and-in-front of the
          avatar. A directional light's rays travel from its position toward the
          origin, so placing it underground makes the light shine UPWARD into the
          avatar's front/underside (jaw, chest, belly) for the footlight look.
          (Point lights barely register on the VRM's MToon shader — the working
          lights are all directional, so this one is too. Keep Pos Y negative.) */}
      <directionalLight
        position={s.floorLightPosition}
        intensity={s.floorLightIntensity}
        color={s.floorLightColor}
      />
      <pointLight
        position={s.rimLightPosition}
        intensity={s.rimLightIntensity}
        color={s.rimLightColor}
        distance={s.rimLightDistance}
      />
      <SafeEnvironment preset={s.environmentPreset} />
    </>
  );
}
