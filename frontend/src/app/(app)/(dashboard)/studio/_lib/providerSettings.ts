import { defaultMediaModel, hasEnded, modelsOfKind, type MediaModel, type MediaModelLibrary } from "@/app/models/mediaModels";
import type {
  MediaGeneration,
  MediaGenerationRequest,
  MediaProviderCapabilities,
  MediaProviderId,
} from "./mediaApi";

function ratioNumber(value: string): number | null {
  const [width, height] = value.split(":").map(Number);
  return width > 0 && height > 0 ? width / height : null;
}

export function closestSupportedAspect(
  requested: string | undefined,
  supported: string[],
  fallback: string,
): { value: string; adjusted: boolean } {
  if (!requested || supported.includes(requested)) {
    return { value: requested || fallback, adjusted: false };
  }
  const target = ratioNumber(requested);
  if (target === null || supported.length === 0) return { value: fallback, adjusted: true };

  let best = fallback;
  let difference = Number.POSITIVE_INFINITY;
  for (const option of supported) {
    const ratio = ratioNumber(option);
    if (ratio === null) continue;
    const nextDifference = Math.abs(Math.log(ratio) - Math.log(target));
    if (nextDifference < difference) {
      best = option;
      difference = nextDifference;
    }
  }
  return { value: best, adjusted: best !== requested };
}

export function buildAlternateProviderRequest(
  generation: MediaGeneration,
  target: MediaProviderCapabilities,
  modelId: string,
): { request: MediaGenerationRequest; notice: string | null } {
  const supportedAspects = target.aspect_ratios.image ?? [];
  const defaultAspect = target.default_aspect_ratios.image ?? supportedAspects[0] ?? "1:1";
  const aspect = closestSupportedAspect(generation.aspect_ratio, supportedAspects, defaultAspect);

  const supportedResolutions = target.resolutions.image ?? [];
  const defaultResolution = target.default_resolutions.image ?? supportedResolutions[0] ?? "1k";
  const resolution =
    generation.resolution && supportedResolutions.includes(generation.resolution)
      ? generation.resolution
      : defaultResolution;

  const adjustments: string[] = [];
  if (aspect.adjusted) adjustments.push(`${generation.aspect_ratio ?? "default"} → ${aspect.value}`);
  if (resolution !== generation.resolution) {
    adjustments.push(`${generation.resolution ?? "default"} → ${resolution}`);
  }

  return {
    request: {
      prompt: generation.prompt,
      provider: target.provider,
      model: modelId,
      media_type: "image",
      reference_generation_id: generation.id,
      aspect_ratio: aspect.value,
      resolution,
    },
    notice:
      adjustments.length > 0
        ? `${target.label} uses compatible settings: ${adjustments.join(", ")}`
        : null,
  };
}

/** A picture model from another provider that can rework a picture now, the default first. */
export function alternateModel(
  current: MediaProviderId,
  library: MediaModelLibrary | null,
  providers: MediaProviderCapabilities[],
): { model: MediaModel; provider: MediaProviderCapabilities } | undefined {
  const fallback = defaultMediaModel(library, "image");
  for (const model of [...(fallback ? [fallback] : []), ...modelsOfKind(library, "image")]) {
    const provider = providers.find((item) => item.provider === model.provider);
    if (provider && provider.provider !== current && provider.configured !== false && !hasEnded(model)
      && provider.image_input && model.image_input !== false) return { model, provider };
  }
  return undefined;
}

/**
 * A backend reason without its "(/settings/…)" path: Studio shows a link instead.
 * Someone who can't add a key is told who can (TASK-4300).
 */
export function withoutSettingsPath(reason: string | null | undefined, canManage = true): string {
  const text = (reason ?? "").replace(/\s*\(\/settings\/[^)]*\)/g, "");
  return canManage ? text : text.replace(/\bAdd one in Settings\b/g, "An admin can add one in Settings");
}

/**
 * Why the chosen provider can't run, or null when it can. With nothing able to
 * make video, name every way to get it rather than only the chosen provider's.
 */
export function providerOffReason(
  selected: MediaProviderCapabilities | undefined,
  providers: MediaProviderCapabilities[],
  mode: "image" | "video",
  canManage = true,
): { text: string; needsKey: boolean } | null {
  if (selected?.configured !== false) return null;
  const anyReady = providers.some((item) => item.media_types.includes(mode) && item.configured !== false);
  if (mode === "video" && !anyReady) {
    return { text: "Video needs an xAI key or a computer with a supported GPU.", needsKey: true };
  }
  if (selected.provider === "local-video") {
    return { text: "Can't reach the local video service.", needsKey: false };
  }
  return {
    text: withoutSettingsPath(selected.unavailable_reason || `${selected.label} needs an API key. Add one in Settings → Models.`, canManage),
    needsKey: true,
  };
}
