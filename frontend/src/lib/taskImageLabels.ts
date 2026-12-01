/**
 * TASK-2494: what each task image is for.
 *
 * A task's images were one flat list, so the screenshots of every preview and
 * acceptance round piled up next to the user's own reference images. Each
 * image may now carry a role and a caption, stored beside the list and keyed
 * by the exact `imageUrls` entry:
 *
 * - `requirement`: what was asked for (the user's screenshots, references).
 * - `result`: the current evidence of what was built.
 * - `history`: earlier results, kept but no longer current.
 *
 * An image without a role is Unsorted: older images whose provenance nobody
 * recorded. Nothing guesses it, and no image or label is ever deleted by a
 * relabel. Replacing the current result set is explicit (`replaceResults`),
 * so a phone shot and a desktop shot of one round stay current together even
 * when they are attached in separate writes.
 */

export const IMAGE_ROLES = ["requirement", "result", "history"] as const;
export type ImageRole = (typeof IMAGE_ROLES)[number];

export interface ImageLabel {
  role?: ImageRole;
  caption?: string;
}

export type ImageLabels = Record<string, ImageLabel>;

/** One image's change: undefined leaves a part alone, null clears it. */
export interface ImageLabelChange {
  role?: ImageRole | null;
  caption?: string | null;
}

export interface ImageLabelsEdit {
  set: Record<string, ImageLabelChange>;
  /** Move every current result not given the result role in `set` to history. */
  replaceResults: boolean;
}

export const MAX_IMAGE_CAPTION = 200;

const isRole = (value: unknown): value is ImageRole =>
  typeof value === "string" && (IMAGE_ROLES as readonly string[]).includes(value);

/** The stored labels, leniently: anything malformed reads as no label (Unsorted). */
export function readImageLabels(raw: unknown): ImageLabels {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const labels: ImageLabels = {};
  for (const [url, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const { role, caption } = value as Record<string, unknown>;
    const label: ImageLabel = {};
    if (isRole(role)) label.role = role;
    if (typeof caption === "string" && caption.trim()) label.caption = caption.trim();
    if (label.role || label.caption) labels[url] = label;
  }
  return labels;
}

type Parsed = { ok: true; value: ImageLabelsEdit | undefined } | { ok: false; error: string };

/** Reads `imageLabelsSet` / `replaceResults` from a request body; undefined when neither is given. */
export function parseImageLabelsEdit(body: { imageLabelsSet?: unknown; replaceResults?: unknown }): Parsed {
  const { imageLabelsSet, replaceResults } = body;
  if (imageLabelsSet === undefined && replaceResults === undefined) return { ok: true, value: undefined };
  if (replaceResults !== undefined && typeof replaceResults !== "boolean") {
    return { ok: false, error: "replaceResults must be a boolean" };
  }
  if (imageLabelsSet !== undefined && (!imageLabelsSet || typeof imageLabelsSet !== "object" || Array.isArray(imageLabelsSet))) {
    return { ok: false, error: "imageLabelsSet must be an object keyed by image URL" };
  }
  const set: Record<string, ImageLabelChange> = {};
  for (const [url, value] of Object.entries((imageLabelsSet ?? {}) as Record<string, unknown>)) {
    if (!url.trim()) return { ok: false, error: "imageLabelsSet keys must be non-empty image URLs" };
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, error: `imageLabelsSet[${url}] must be an object with role and/or caption` };
    }
    const { role, caption } = value as Record<string, unknown>;
    const change: ImageLabelChange = {};
    if (role !== undefined) {
      if (role !== null && !isRole(role)) {
        return { ok: false, error: `imageLabelsSet[${url}].role must be one of ${IMAGE_ROLES.join(", ")} or null` };
      }
      change.role = role;
    }
    if (caption !== undefined) {
      if (caption !== null && typeof caption !== "string") {
        return { ok: false, error: `imageLabelsSet[${url}].caption must be a string or null` };
      }
      if (typeof caption === "string" && caption.trim().length > MAX_IMAGE_CAPTION) {
        return { ok: false, error: `imageLabelsSet[${url}].caption is longer than ${MAX_IMAGE_CAPTION} characters` };
      }
      change.caption = caption;
    }
    set[url] = change;
  }
  if (Object.keys(set).length === 0 && !replaceResults) return { ok: true, value: undefined };
  return { ok: true, value: { set, replaceResults: replaceResults === true } };
}

/**
 * The labels after an edit, against the task's final image list. Labels of
 * images no longer on the task are dropped; an edit naming an image that
 * isn't on the task is an error (returned as `missing`). Returns `labels:
 * null` when nothing changes.
 */
export function applyImageLabelsEdit(
  current: ImageLabels,
  imageUrls: readonly string[],
  edit: ImageLabelsEdit | undefined,
): { labels: ImageLabels | null; missing: string[] } {
  const onTask = new Set(imageUrls);
  const missing = edit ? Object.keys(edit.set).filter((url) => !onTask.has(url)) : [];
  if (missing.length > 0) return { labels: null, missing };

  const next: ImageLabels = {};
  for (const [url, label] of Object.entries(current)) if (onTask.has(url)) next[url] = { ...label };
  if (edit?.replaceResults) {
    for (const [url, label] of Object.entries(next)) {
      if (label.role === "result" && edit.set[url]?.role !== "result") label.role = "history";
    }
  }
  for (const [url, change] of Object.entries(edit?.set ?? {})) {
    const label: ImageLabel = { ...next[url] };
    if (change.role === null) delete label.role;
    else if (change.role !== undefined) label.role = change.role;
    if (change.caption === null || (typeof change.caption === "string" && !change.caption.trim())) delete label.caption;
    else if (change.caption !== undefined) label.caption = change.caption.trim();
    if (label.role || label.caption) next[url] = label;
    else delete next[url];
  }
  return { labels: sameLabels(current, next) ? null : next, missing: [] };
}

function sameLabels(a: ImageLabels, b: ImageLabels): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => b[k] !== undefined && a[k].role === b[k].role && a[k].caption === b[k].caption);
}

export type ImageGroupKey = ImageRole | "unsorted";

export interface ImageGroupItem {
  url: string;
  caption?: string;
}

export interface ImageGroup {
  key: ImageGroupKey;
  title: string;
  items: ImageGroupItem[];
}

const GROUP_ORDER: { key: ImageGroupKey; title: string }[] = [
  { key: "requirement", title: "Requirements" },
  { key: "result", title: "Current result" },
  { key: "unsorted", title: "Unsorted" },
  { key: "history", title: "History" },
];

/** The task's images in display groups, each in attachment order; empty groups omitted. */
export function groupTaskImages(imageUrls: readonly string[], labels: ImageLabels): ImageGroup[] {
  const groups = GROUP_ORDER.map(({ key, title }) => ({ key, title, items: [] as ImageGroupItem[] }));
  const byKey = new Map(groups.map((g) => [g.key, g]));
  for (const url of imageUrls) {
    const label = labels[url];
    byKey.get(label?.role ?? "unsorted")!.items.push({ url, ...(label?.caption ? { caption: label.caption } : {}) });
  }
  return groups.filter((g) => g.items.length > 0);
}
