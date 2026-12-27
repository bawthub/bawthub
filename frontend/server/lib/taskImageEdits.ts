/**
 * TASK-1526: add or remove task images without replacing the whole list.
 *
 * `imageUrls` in a PATCH replaces the list with what the caller read earlier,
 * so two writers that each append one image can lose one of them. An edit
 * names only the strings to add and remove; the task write applies it to the
 * list it holds under the row lock, so concurrent edits all land.
 */

export interface ImageUrlsEdit {
  add: string[];
  remove: string[];
}

type Parsed = { ok: true; value: ImageUrlsEdit | undefined } | { ok: false; error: string };

export function stringList(name: string, raw: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw) || !raw.every((u) => typeof u === "string" && u.trim() !== "")) {
    return { ok: false, error: `${name} must be an array of non-empty strings` };
  }
  return { ok: true, value: raw as string[] };
}

/** Reads `imageUrlsAdd` / `imageUrlsRemove` from a PATCH body; undefined when neither is given. */
export function parseImageUrlsEdit(body: { imageUrls?: unknown; imageUrlsAdd?: unknown; imageUrlsRemove?: unknown }): Parsed {
  const { imageUrls, imageUrlsAdd, imageUrlsRemove } = body;
  if (imageUrlsAdd === undefined && imageUrlsRemove === undefined) return { ok: true, value: undefined };
  if (imageUrls !== undefined) {
    return { ok: false, error: "imageUrls replaces the list; send it or imageUrlsAdd/imageUrlsRemove, not both" };
  }
  const add = stringList("imageUrlsAdd", imageUrlsAdd);
  if (!add.ok) return add;
  const remove = stringList("imageUrlsRemove", imageUrlsRemove);
  if (!remove.ok) return remove;
  const overlap = add.value.find((u) => remove.value.includes(u));
  if (overlap !== undefined) return { ok: false, error: `${overlap} is in both imageUrlsAdd and imageUrlsRemove` };
  return { ok: true, value: { add: add.value, remove: remove.value } };
}

/**
 * The list after the edit: removed strings dropped, new ones appended in
 * order, nothing doubled. Returns null when the list would not change.
 */
export function applyImageUrlsEdit(current: readonly string[], edit: ImageUrlsEdit): string[] | null {
  const remove = new Set(edit.remove);
  const next = current.filter((u) => !remove.has(u));
  for (const url of edit.add) if (!next.includes(url)) next.push(url);
  const unchanged = next.length === current.length && next.every((u, i) => u === current[i]);
  return unchanged ? null : next;
}
