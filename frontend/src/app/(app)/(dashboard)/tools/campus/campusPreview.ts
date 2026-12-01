/**
 * Which preview site a building links to and how to describe it (TASK-2131).
 * Pure: every value comes from the campus feed (pool config and the house's
 * own report), never derived from hostnames here.
 */
import { MANSION_RUNTIME, runtimePlace, type CampusState, type HousePreviewState, type PlaceId } from "./campusModel";
import { publicSurfaceUrl } from "@/lib/publicSurfaceUrls";

export interface PlacePreview {
  /** Origin to open, e.g. https://dev1.example.com; null when not configured. */
  host: string | null;
  /** The shared dev site the mansion links to. */
  shared: boolean;
  /** Houses only: what the preview serves (undefined for the mansion). */
  preview?: HousePreviewState;
  /** Houses only: whether the house bridge is up. */
  houseState?: string;
  /** Houses only: configured, up and occupied; otherwise its preview is idle. */
  available?: boolean;
  /** Houses only: the house id (for the gated-preview link route). */
  houseId?: string;
}

/** The preview a building links to, or null when it has none. */
export function placePreview(state: CampusState, place: PlaceId): PlacePreview | null {
  if (place === runtimePlace(MANSION_RUNTIME)) {
    return state.mansionPreviewHost ? { host: state.mansionPreviewHost, shared: true } : null;
  }
  if (!place.startsWith("house:")) return null;
  const house = state.houses[place.slice(6)];
  if (!house) return null;
  // null = nothing running; absent = an older backend that can't say.
  const preview = house.preview === undefined ? "unknown" : house.preview;
  // TASK-2189/2228: a house preview counts only while the house is configured,
  // up and occupied (hidden tenants included). Tone, sign chip, card link and
  // building click all derive from this one rule.
  const occupied = house.tenants.length > 0 || (house.hidden_tenants ?? 0) > 0;
  const available = house.configured && house.state === "up" && occupied;
  return { host: house.preview_host, shared: false, preview, houseState: house.state, available, houseId: house.id };
}

/**
 * The URL that opens a preview. A gated house preview (TASK-2390) goes through
 * BawtHub's one-use link route, which redirects into the house; anything else
 * opens its sanitised origin directly.
 */
export function previewOpenUrl(p: PlacePreview): string | null {
  const direct = publicSurfaceUrl(p.host);
  const serving = p.preview && p.preview !== "unknown" ? p.preview : null;
  if (direct && serving?.gated && p.houseId) {
    return `/api/campus/houses/${encodeURIComponent(p.houseId)}/preview`;
  }
  return direct;
}

export type PreviewTone = "live" | "starting" | "idle" | "down" | "unknown";

export function previewTone(p: PlacePreview): PreviewTone {
  if (p.shared) return "live";
  if (p.houseState === "down" || p.houseState === "recreating") return "down";
  if (p.available === false) return "idle";
  if (p.preview === "unknown" || p.preview === undefined) return "unknown";
  if (p.preview === null) return "idle";
  return p.preview.up ? "live" : "starting";
}

/** Only a live preview (or the shared dev site) is a link (TASK-2135). */
export function previewLinkable(p: PlacePreview): boolean {
  return publicSurfaceUrl(p.host) !== null && previewTone(p) === "live";
}

export const TONE_TEXT: Record<PreviewTone, string> = {
  live: "Preview live",
  starting: "Preview starting",
  idle: "No preview running",
  down: "House is down",
  unknown: "Preview status unknown",
};

export function hostLabel(host: string): string {
  try {
    return new URL(host).host;
  } catch {
    return host;
  }
}
