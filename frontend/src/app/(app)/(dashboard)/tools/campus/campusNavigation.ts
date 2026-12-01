import { publicSurfaceUrl } from "@/lib/publicSurfaceUrls";
import { PLAYGROUND_PATH } from "@/app/notifications/pushEntry";
import { CAFE, MANSION_RUNTIME, PLAYGROUND, runtimePlace, type CampusState, type PlaceId } from "./campusModel";
import { placePreview, previewLinkable, previewOpenUrl } from "./campusPreview";

export interface SurfaceDestination {
  url: string | null;
  label: string;
  unavailable: string;
  /** An app route: navigate in this tab instead of opening a new one. */
  internal?: boolean;
}

export const PLAYGROUND_ROUTE = PLAYGROUND_PATH;

export function surfaceDestination(state: CampusState, place: PlaceId, productionUrl: string | null): SurfaceDestination {
  if (place === PLAYGROUND) {
    return { url: PLAYGROUND_ROUTE, label: "Open Playground", unavailable: "", internal: true };
  }
  if (place === CAFE) {
    return { url: publicSurfaceUrl(productionUrl), label: "Open production site", unavailable: "No production site configured" };
  }
  const preview = placePreview(state, place);
  const shared = place === runtimePlace(MANSION_RUNTIME);
  return {
    url: preview && previewLinkable(preview) ? previewOpenUrl(preview) : null,
    label: shared ? "Open dev site" : "Open preview",
    unavailable: shared ? "No dev site configured" : "No preview running",
  };
}

/** Keep new-tab opening in the user gesture: no delayed popup or blank tab. */
export function activateSurface(destination: SurfaceDestination, actions: {
  effect: () => void;
  open: (url: string, target: string, features: string) => void;
  navigate: (path: string) => void;
  notice: (text: string) => void;
}): void {
  actions.effect();
  if (destination.url && destination.internal) actions.navigate(destination.url);
  else if (destination.url) actions.open(destination.url, "_blank", "noopener,noreferrer");
  else actions.notice(destination.unavailable);
}

export function surfaceTooltip(state: CampusState, place: PlaceId, destination: SurfaceDestination): string {
  if (destination.internal) return destination.label;
  const p = placePreview(state, place)?.preview;
  const serving = p && p !== "unknown" ? p : null;
  const details = serving ? [serving.task, serving.branch, serving.commit].filter(Boolean).join(" · ") : "";
  return [
    destination.url ? `${destination.label}: ${destination.url} (new tab)` : destination.unavailable,
    details,
    "Task and checkout details are also in Directory.",
  ].filter(Boolean).join("\n");
}
