/**
 * TASK-3460: `avatar_preset_changed` frames carry the preset a bot put on the
 * user's avatar; windowRelays relays them as this window event and an open
 * viewer of that model applies it like a Presets-panel pick.
 */
export const AVATAR_PRESET_CHANGED_WINDOW_EVENT = "app:avatar-preset-changed";

export interface AvatarPresetChange {
  modelPath: string;
  preset: {
    id: string;
    name: string;
    meshVisibility: Record<string, boolean>;
    morphOverrides: Record<string, number>;
    materialOverrides: Record<string, unknown> | null;
  };
}

export function parseAvatarPresetChanged(detail: unknown): AvatarPresetChange | null {
  const raw = detail as { _type?: unknown; modelPath?: unknown; preset?: unknown } | null;
  if (!raw || raw._type !== "avatar_preset_changed" || typeof raw.modelPath !== "string") return null;
  const p = raw.preset as AvatarPresetChange["preset"] | null;
  if (!p || typeof p.id !== "string" || typeof p.name !== "string"
    || !p.meshVisibility || typeof p.meshVisibility !== "object"
    || !p.morphOverrides || typeof p.morphOverrides !== "object") return null;
  return { modelPath: raw.modelPath, preset: p };
}
